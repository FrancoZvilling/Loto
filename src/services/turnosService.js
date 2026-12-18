import {
  doc,
  runTransaction,
  writeBatch,
  collection,
  getDoc,
  setDoc,
  updateDoc,
  query,
  where,
  orderBy,
  getDocs,
  onSnapshot
} from 'firebase/firestore';
import { crearNotificacion } from './notificacionesService';
import { actualizarPreciosEstudio, isValidEstudioId } from './estudioService';
import { HORARIOS_POR_DIA } from '../utils/calendarUtils';

const EMAIL_BASICO_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const isValidIsoDate = (fecha) => {
  if (typeof fecha !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return false;
  const [y, m, d] = fecha.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};

const isValidHora = (hora) => {
  if (typeof hora !== 'string' || !/^\d{2}:\d{2}$/.test(hora)) return false;
  const [h, m] = hora.split(':').map(Number);
  return h >= 0 && h <= 23 && m >= 0 && m <= 59;
};

/**
 * Ejecuta operaciones Firestore en lotes particionados (<= 450 ops por batch)
 * para evitar el límite estricto de 500 escrituras por writeBatch.
 */
const commitBatchedOperations = async (db, operations, maxOpsPerBatch = 450) => {
  for (let i = 0; i < operations.length; i += maxOpsPerBatch) {
    const chunk = operations.slice(i, i + maxOpsPerBatch);
    const batch = writeBatch(db);
    for (const op of chunk) {
      if (op.type === 'set') batch.set(op.ref, op.data);
      else if (op.type === 'update') batch.update(op.ref, op.data);
      else if (op.type === 'delete') batch.delete(op.ref);
    }
    await batch.commit();
  }
};

// ============================================================================
// ASISTENCIAS E INASISTENCIAS (SOLO TURNOS FIJOS, MULTI-ESTUDIO)
// ============================================================================

/**
 * Registra la asistencia de un alumno en su turno fijo dentro de un estudio:
 * guarda en el historial interno del usuario y descuenta clases_restantes.
 */
export const registrarAsistenciaAlumno = async (db, estudioId, uid, fechaIsoString, horaTurno) => {
  if (!isValidEstudioId(estudioId)) {
    return { success: false, error: 'ID de estudio inválido.' };
  }
  if (!uid || !isValidIsoDate(fechaIsoString) || !isValidHora(horaTurno)) {
    return { success: false, error: 'Datos de fecha u horario inválidos.' };
  }

  const estudioRef = doc(db, 'estudios', estudioId);
  const userRef = doc(db, 'estudios', estudioId, 'usuarios', uid);
  const feriadoRef = doc(db, 'estudios', estudioId, 'feriados', fechaIsoString);

  try {
    await runTransaction(db, async (transaction) => {
      const estudioDoc = await transaction.get(estudioRef);
      const userDoc = await transaction.get(userRef);
      const feriadoDoc = await transaction.get(feriadoRef);

      if (!estudioDoc.exists() || estudioDoc.data()?.activo === false) {
        throw new Error('El estudio se encuentra temporalmente inactivo.');
      }
      if (!userDoc.exists()) throw new Error('Usuario no encontrado');

      const data = userDoc.data();
      // Validar rol y estado activo (BUG-038)
      if (data.rol && data.rol !== 'alumno') {
        throw new Error('Solo los alumnos pueden registrar asistencia.');
      }
      if (data.estado === 'inactivo') {
        throw new Error('Tu cuenta se encuentra inactiva.');
      }

      const idTurno = `${fechaIsoString}_${horaTurno}`;

      // Rechazar días feriado y clases ya canceladas para evitar doble descuento (BUG-038)
      if (feriadoDoc.exists() || data.feriados_disfrutados?.includes(fechaIsoString)) {
        throw new Error('No podés registrar asistencia en un día feriado.');
      }
      if ((data.clases_canceladas || []).includes(idTurno)) {
        throw new Error('Esta clase fue cancelada previamente.');
      }

      const clasesRestantes = data.clases_restantes ?? 0;

      // Validar vigencia de pago (BUG-006)
      if (!data.vencimiento_pago || fechaIsoString > data.vencimiento_pago) {
        throw new Error('Tu mensualidad está vencida. Regularizá tu pago para registrar asistencia.');
      }

      const historial = [...(data.historial_asistencias || [])];
      const indexRegistro = historial.findIndex((h) => h.fecha === fechaIsoString && h.hora === horaTurno);
      let yaDescontado = false;

      if (indexRegistro !== -1) {
        const registroPrevio = historial[indexRegistro];
        if (registroPrevio.estado === 'presente') {
          throw new Error('Ya registraste tu asistencia para esta clase.');
        }

        // Si ya era 'ausente' definitivo o figura descontada, no volver a descontar (BUG-005)
        yaDescontado = registroPrevio.estado === 'ausente' || registroPrevio.descontada === true;

        if (!yaDescontado && clasesRestantes <= 0) {
          throw new Error('No tenés clases restantes en tu abono actual.');
        }

        // Si había avisado que faltaba o se corrige una falta, actualizamos a presente
        historial[indexRegistro] = {
          ...registroPrevio,
          estado: 'presente',
          descontada: true,
          timestamp: new Date().toISOString()
        };
      } else {
        if (clasesRestantes <= 0) {
          throw new Error('No tenés clases restantes en tu abono actual.');
        }

        historial.push({
          fecha: fechaIsoString,
          hora: horaTurno,
          estado: 'presente',
          descontada: true,
          timestamp: new Date().toISOString()
        });
      }

      const updateData = {
        historial_asistencias: historial
      };

      if (!yaDescontado) {
        updateData.clases_restantes = Math.max(0, clasesRestantes - 1);
      }

      transaction.update(userRef, updateData);
    });
    return { success: true };
  } catch (error) {
    console.error('Error registrando asistencia:', error);
    return { success: false, error: error.message };
  }
};

/**
 * Registra un aviso de inasistencia anticipado ('ausente_avisado', descontada: false).
 * Requiere al menos 2 horas de anticipación (hora Argentina UTC-3) y vigencia de pago.
 * El descuento de clases_restantes se ejecuta en el cron de servidor (hourlyAbsenceSweep) cuando la clase finaliza.
 */
export const registrarInasistenciaAlumno = async (db, estudioId, uid, fechaIsoString, horaTurno) => {
  if (!isValidEstudioId(estudioId)) {
    return { success: false, error: 'ID de estudio inválido.' };
  }
  if (!uid || !isValidIsoDate(fechaIsoString) || !isValidHora(horaTurno)) {
    return { success: false, error: 'Datos de fecha u horario inválidos.' };
  }

  // Validar límite de anticipación mínima de 2 horas en hora Argentina (UTC-3) (BUG-008)
  const classDate = new Date(`${fechaIsoString}T${horaTurno}:00-03:00`);
  const diffHours = (classDate.getTime() - Date.now()) / (1000 * 60 * 60);
  if (Number.isNaN(diffHours) || diffHours < 2) {
    return { success: false, error: 'Solo podés avisar tu inasistencia hasta 2 horas antes del inicio de la clase.' };
  }

  const estudioRef = doc(db, 'estudios', estudioId);
  const userRef = doc(db, 'estudios', estudioId, 'usuarios', uid);
  const feriadoRef = doc(db, 'estudios', estudioId, 'feriados', fechaIsoString);

  try {
    await runTransaction(db, async (transaction) => {
      const estudioDoc = await transaction.get(estudioRef);
      const userDoc = await transaction.get(userRef);
      const feriadoDoc = await transaction.get(feriadoRef);

      if (!estudioDoc.exists() || estudioDoc.data()?.activo === false) {
        throw new Error('El estudio se encuentra temporalmente inactivo.');
      }
      if (!userDoc.exists()) throw new Error('Usuario no encontrado');

      const data = userDoc.data();
      // Validar rol, estado activo, saldo disponible y feriados/cancelaciones (BUG-039)
      if (data.rol && data.rol !== 'alumno') {
        throw new Error('Solo los alumnos pueden avisar inasistencias.');
      }
      if (data.estado === 'inactivo') {
        throw new Error('Tu cuenta se encuentra inactiva.');
      }

      const idTurno = `${fechaIsoString}_${horaTurno}`;
      if ((data.clases_restantes ?? 0) <= 0) {
        throw new Error('No tenés clases restantes disponibles en tu abono.');
      }
      if (feriadoDoc.exists() || data.feriados_disfrutados?.includes(fechaIsoString)) {
        throw new Error('No podés avisar inasistencia en un día feriado.');
      }
      if ((data.clases_canceladas || []).includes(idTurno)) {
        throw new Error('Esta clase ya fue cancelada previamente.');
      }

      // Validar vigencia de pago para la fecha de la clase (BUG-008)
      if (!data.vencimiento_pago || fechaIsoString > data.vencimiento_pago) {
        throw new Error('No podés avisar inasistencia para una clase posterior a tu fecha de vencimiento.');
      }

      const historial = data.historial_asistencias || [];
      const yaRegistrado = historial.some((h) => h.fecha === fechaIsoString && h.hora === horaTurno);
      if (yaRegistrado) {
        throw new Error('Ya hay un registro para esta clase.');
      }

      const nuevoRegistro = {
        fecha: fechaIsoString,
        hora: horaTurno,
        estado: 'ausente_avisado',
        descontada: false,
        timestamp: new Date().toISOString()
      };

      transaction.update(userRef, {
        historial_asistencias: [...historial, nuevoRegistro]
      });
    });

    // Notificar al admin del mismo estudio
    try {
      const userSnap = await getDoc(userRef);
      const nombreAlumno = userSnap.exists()
        ? `${userSnap.data().nombre} ${userSnap.data().apellido || ''}`.trim()
        : 'Un alumno';
      const [, mm, dd] = fechaIsoString.split('-');
      const adminMsg = `**${nombreAlumno}** avisó que no asistirá a la clase del día **${dd}/${mm} a las ${horaTurno} hs**.`;
      await crearNotificacion(db, estudioId, 'admin', 'inasistencia', 'Aviso de Inasistencia', adminMsg);
    } catch (notifErr) {
      console.error('Error al enviar notif a admin:', notifErr);
    }

    return { success: true };
  } catch (error) {
    console.error('Error registrando inasistencia:', error);
    return { success: false, error: error.message };
  }
};

// ============================================================================
// MÓDULO DE PAGOS Y FACTURACIÓN (MULTI-ESTUDIO)
// ============================================================================

/**
 * Registra un pago para un alumno de un estudio, extiende su vencimiento +30 días (UTC-3)
 * y guarda el recibo y la notificación de forma atómica.
 */
export const registrarPagoAlumno = async (db, estudioId, uid, monto, nombreAdmin = 'Admin') => {
  if (!isValidEstudioId(estudioId)) {
    return { success: false, error: 'ID de estudio inválido.' };
  }
  if (!uid || typeof uid !== 'string') {
    return { success: false, error: 'ID de alumno inválido.' };
  }
  if (typeof monto !== 'number' || !Number.isFinite(monto) || monto <= 0) {
    return { success: false, error: 'El monto del pago debe ser un número mayor a 0.' };
  }

  const estudioRef = doc(db, 'estudios', estudioId);
  const userRef = doc(db, 'estudios', estudioId, 'usuarios', uid);
  const nuevoPagoRef = doc(collection(db, 'estudios', estudioId, 'pagos_historial'));

  try {
    await runTransaction(db, async (transaction) => {
      const estudioDoc = await transaction.get(estudioRef);
      const userDoc = await transaction.get(userRef);

      if (!estudioDoc.exists() || estudioDoc.data()?.activo === false) {
        throw new Error('El estudio se encuentra temporalmente inactivo.');
      }
      if (!userDoc.exists()) throw new Error('Usuario no encontrado');

      const data = userDoc.data();

      // Validar que sea un alumno activo (BUG-017)
      if (data.rol !== 'alumno') {
        throw new Error('Solo se pueden registrar pagos para usuarios con rol alumno.');
      }
      if (data.estado === 'inactivo') {
        throw new Error('No se puede registrar un pago para un alumno inactivo.');
      }

      // Protección de idempotencia anti doble cobro consecutivo (ventana 60s) (BUG-018)
      const ahoraMs = Date.now();
      if (data.ultimo_pago_timestamp && (ahoraMs - data.ultimo_pago_timestamp) < 60000) {
        throw new Error('Ya se registró un pago hace instantes para este alumno. Evitá duplicar el cobro.');
      }

      // Calcular hoy en Argentina (UTC-3) independiente del TZ del runtime (BUG-020)
      const argNow = new Date(ahoraMs - (3 * 3600000));
      const hoyStr = `${argNow.getUTCFullYear()}-${String(argNow.getUTCMonth() + 1).padStart(2, '0')}-${String(argNow.getUTCDate()).padStart(2, '0')}`;

      // Si ya tiene vencimiento futuro en calendario ARG, sumamos 30 días a ese. Si no, sumamos 30 días a HOY (ARG).
      const baseDateStr = (data.vencimiento_pago && isValidIsoDate(data.vencimiento_pago) && data.vencimiento_pago > hoyStr)
        ? data.vencimiento_pago
        : hoyStr;

      const [baseY, baseM, baseD] = baseDateStr.split('-').map(Number);
      const vencUtc = new Date(Date.UTC(baseY, baseM - 1, baseD + 30));

      // Formato YYYY-MM-DD (aritmética UTC pura, inmune a TZ)
      const mesAbonadoStr = `${vencUtc.getUTCFullYear()}-${String(vencUtc.getUTCMonth() + 1).padStart(2, '0')}-${String(vencUtc.getUTCDate()).padStart(2, '0')}`;
      const fechaVencNotif = `${vencUtc.getUTCDate()}/${vencUtc.getUTCMonth() + 1}/${vencUtc.getUTCFullYear()}`;

      // 1. Reinicio no acumulativo al cupo del plan
      const clasesNuevas = data.plan || 8;
      const clasesCanceladasFuturas = (data.clases_canceladas || []).filter((c) => c >= hoyStr);
      // Marcar feriados de ciclos anteriores como sin reembolso al reiniciar cupo por renovación (BUG-040)
      const feriadosSinDescuentoActualizados = Array.from(
        new Set([...(data.feriados_sin_descuento || []), ...(data.feriados_disfrutados || [])])
      );

      transaction.update(userRef, {
        vencimiento_pago: mesAbonadoStr,
        clases_restantes: clasesNuevas,
        clases_canceladas: clasesCanceladasFuturas,
        feriados_sin_descuento: feriadosSinDescuentoActualizados,
        ultimo_pago_timestamp: ahoraMs
      });

      // 2. Registrar el historial financiero del estudio (con snapshot previo para permitir anulación segura)
      transaction.set(nuevoPagoRef, {
        alumnoId: uid,
        alumnoNombre: data.nombre,
        monto: monto,
        fecha_pago: new Date().toISOString(),
        vencimiento_otorgado: mesAbonadoStr,
        vencimiento_anterior: data.vencimiento_pago || null,
        clases_anteriores: typeof data.clases_restantes === 'number' ? data.clases_restantes : 0,
        estado: 'activo',
        registrado_por: nombreAdmin
      });

      // 3. Crear notificación dentro del estudio
      const notifRef = doc(collection(db, 'estudios', estudioId, 'notificaciones'));
      transaction.set(notifRef, {
        usuarioId: uid,
        tipo: 'pago',
        titulo: 'Pago Recibido',
        mensaje: `Tu pago de $${monto} fue registrado exitosamente. Tu próximo vencimiento es el ${fechaVencNotif}.`,
        leida: false,
        fecha: new Date().toISOString()
      });
    });
    return { success: true };
  } catch (error) {
    console.error('Error al registrar pago:', error);
    return { success: false, error: error.message };
  }
};

/**
 * Permite al SuperAdmin ajustar manualmente vencimiento_pago y clases_restantes de un alumno
 * (útil al migrar alumnos existentes a mitad de mes o corregir saldos).
 */
export const ajustarAbonoAlumno = async (db, estudioId, uid, { vencimiento_pago, clases_restantes }) => {
  if (!isValidEstudioId(estudioId)) {
    return { success: false, error: 'ID de estudio inválido.' };
  }
  if (!uid || typeof uid !== 'string') {
    return { success: false, error: 'ID de alumno inválido.' };
  }

  const clasesNum = Number(clases_restantes);
  if (!Number.isInteger(clasesNum) || clasesNum < 0 || clasesNum > 60) {
    return { success: false, error: 'Las clases restantes deben ser un número entero entre 0 y 60.' };
  }

  const vencLimpio = typeof vencimiento_pago === 'string' ? vencimiento_pago.trim() : '';
  if (vencLimpio && !isValidIsoDate(vencLimpio)) {
    return { success: false, error: 'La fecha de vencimiento debe tener formato YYYY-MM-DD válido.' };
  }

  const estudioRef = doc(db, 'estudios', estudioId);
  const userRef = doc(db, 'estudios', estudioId, 'usuarios', uid);

  try {
    await runTransaction(db, async (transaction) => {
      const estudioDoc = await transaction.get(estudioRef);
      const userDoc = await transaction.get(userRef);

      if (!estudioDoc.exists() || estudioDoc.data()?.activo === false) {
        throw new Error('El estudio se encuentra temporalmente inactivo.');
      }
      if (!userDoc.exists()) {
        throw new Error('Alumno no encontrado.');
      }
      const data = userDoc.data();
      if (data.rol !== 'alumno') {
        throw new Error('Solo se puede ajustar el abono de usuarios con rol alumno.');
      }
      if (data.estado === 'inactivo') {
        throw new Error('No se puede ajustar el abono de un alumno inactivo.');
      }

      transaction.update(userRef, {
        vencimiento_pago: vencLimpio || null,
        clases_restantes: clasesNum,
        ultimo_ajuste_timestamp: Date.now()
      });
    });
    return { success: true };
  } catch (error) {
    console.error('Error al ajustar abono del alumno:', error);
    return { success: false, error: error.message };
  }
};

/**
 * Anula un pago mal registrado de forma atómica: marca el comprobante como 'anulado'
 * y revierte vencimiento_pago y clases_restantes del alumno si corresponde al último ciclo.
 */
export const anularPagoAlumno = async (db, estudioId, pagoId, motivo = '') => {
  if (!isValidEstudioId(estudioId) || !pagoId) {
    return { success: false, error: 'Parámetros inválidos.' };
  }

  const estudioRef = doc(db, 'estudios', estudioId);
  const pagoRef = doc(db, 'estudios', estudioId, 'pagos_historial', pagoId);

  try {
    await runTransaction(db, async (transaction) => {
      const estudioDoc = await transaction.get(estudioRef);
      const pagoDoc = await transaction.get(pagoRef);

      if (!estudioDoc.exists() || estudioDoc.data()?.activo === false) {
        throw new Error('El estudio se encuentra temporalmente inactivo.');
      }
      if (!pagoDoc.exists()) {
        throw new Error('Comprobante de pago no encontrado.');
      }

      const pago = pagoDoc.data();
      if (pago.estado === 'anulado') {
        throw new Error('Este pago ya fue anulado anteriormente.');
      }

      const userRef = pago.alumnoId ? doc(db, 'estudios', estudioId, 'usuarios', pago.alumnoId) : null;
      const userDoc = userRef ? await transaction.get(userRef) : null;

      transaction.update(pagoRef, {
        estado: 'anulado',
        fecha_anulacion: new Date().toISOString(),
        motivo_anulacion: typeof motivo === 'string' ? motivo.trim() : ''
      });

      if (userDoc && userDoc.exists()) {
        const userData = userDoc.data();
        const coincideVencimiento =
          pago.vencimiento_otorgado && userData.vencimiento_pago === pago.vencimiento_otorgado;

        if (coincideVencimiento) {
          let vencimientoRevertido = null;
          let clasesRevertidas = 0;

          if ('vencimiento_anterior' in pago) {
            vencimientoRevertido = pago.vencimiento_anterior || null;
            clasesRevertidas = Math.max(0, Number(pago.clases_anteriores ?? 0));
          } else if (isValidIsoDate(pago.vencimiento_otorgado)) {
            const [y, m, d] = pago.vencimiento_otorgado.split('-').map(Number);
            const prevUtc = new Date(Date.UTC(y, m - 1, d - 30));
            vencimientoRevertido = `${prevUtc.getUTCFullYear()}-${String(prevUtc.getUTCMonth() + 1).padStart(2, '0')}-${String(prevUtc.getUTCDate()).padStart(2, '0')}`;
            clasesRevertidas = 0;
          }

          transaction.update(userRef, {
            vencimiento_pago: vencimientoRevertido,
            clases_restantes: clasesRevertidas,
            ultimo_pago_timestamp: null
          });
        }
      }
    });
    return { success: true };
  } catch (error) {
    console.error('Error al anular pago:', error);
    return { success: false, error: error.message };
  }
};

/**
 * Actualiza los precios de los planes del estudio (estudios/{estudioId}.precios).
 */
export const actualizarPrecios = async (db, estudioId, nuevosPrecios) => {
  return actualizarPreciosEstudio(db, estudioId, nuevosPrecios);
};

// ============================================================================
// MÓDULO DE FERIADOS (MULTI-ESTUDIO)
// ============================================================================

/**
 * Declara un feriado en el estudio y cancela las clases de ese día.
 * Al declarar feriado NO se otorgan créditos, simplemente el alumno pierde la clase.
 */
export const declararFeriado = async (db, estudioId, fecha) => {
  try {
    if (!isValidEstudioId(estudioId)) {
      return { success: false, error: 'ID de estudio inválido.' };
    }
    if (!isValidIsoDate(fecha)) {
      return { success: false, error: 'Formato de fecha inválido. Debe ser YYYY-MM-DD.' };
    }

    const estudioSnap = await getDoc(doc(db, 'estudios', estudioId));
    if (!estudioSnap.exists() || estudioSnap.data()?.activo === false) {
      return { success: false, error: 'El estudio se encuentra temporalmente inactivo.' };
    }

    // 1. Identificar el día de la semana (UTC puro, independiente de TZ)
    const [year, month, day] = fecha.split('-').map(Number);
    const dateObj = new Date(Date.UTC(year, month - 1, day));
    const diasMapLargo = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
    const diaSemana = diasMapLargo[dateObj.getUTCDay()];

    if (['Domingo', 'Sábado'].includes(diaSemana)) {
      return { success: false, error: 'No se puede declarar feriado un fin de semana.' };
    }

    // 2. Comprobar si el feriado ya existe en este estudio
    const feriadoRef = doc(db, 'estudios', estudioId, 'feriados', fecha);
    const feriadoSnap = await getDoc(feriadoRef);
    if (feriadoSnap.exists()) {
      return { success: false, error: 'Este día ya ha sido declarado como feriado.' };
    }

    const operations = [
      {
        type: 'set',
        ref: feriadoRef,
        data: {
          fecha,
          diaSemana,
          creadoEn: new Date().toISOString()
        }
      }
    ];

    // 3. Buscar alumnos activos de ESTE estudio con turno fijo ese día
    const q = query(
      collection(db, 'estudios', estudioId, 'usuarios'),
      where('rol', '==', 'alumno'),
      where('estado', '==', 'activo')
    );
    const querySnapshot = await getDocs(q);

    querySnapshot.forEach((userDoc) => {
      const data = userDoc.data();
      const turnosFijos = data.turnos_fijos || data.turnosFijos || [];
      const clasesCanceladas = data.clases_canceladas || [];
      const historial = data.historial_asistencias || [];

      // Validar vigencia de pago para la fecha del feriado (BUG-022)
      const vencidoParaFeriado = !data.vencimiento_pago || fecha > data.vencimiento_pago;
      if (vencidoParaFeriado) return;

      // Turnos fijos de ese día que no estén ya cancelados ni ya descontados en historial (BUG-022 / BUG-036)
      const turnosFijosActivosEseDia = turnosFijos.filter((t) => {
        if (t.dia !== diaSemana) return false;
        const idTurno = `${fecha}_${t.hora}`;
        const yaCancelado = clasesCanceladas.includes(idTurno);
        const yaDescontado = historial.some(
          (h) => h.fecha === fecha && h.hora === t.hora && (h.estado === 'presente' || h.estado === 'ausente' || h.descontada === true)
        );
        return !yaCancelado && !yaDescontado;
      });

      if (turnosFijosActivosEseDia.length > 0) {
        const feriadosDisfrutados = data.feriados_disfrutados || [];
        const feriadosSinDescuento = data.feriados_sin_descuento || [];
        const clasesRestantes = data.clases_restantes || 0;

        const updateData = {
          feriados_disfrutados: [...feriadosDisfrutados, fecha],
          clases_restantes: Math.max(0, clasesRestantes - 1)
        };

        // Limpiar avisos ausente_avisado pendientes (descontada: false) de ese día feriado (BUG-036)
        const horasActivas = new Set(turnosFijosActivosEseDia.map((t) => t.hora));
        const tieneAvisoPendiente = historial.some(
          (h) => h.fecha === fecha && horasActivas.has(h.hora) && h.estado === 'ausente_avisado' && !h.descontada
        );
        if (tieneAvisoPendiente) {
          updateData.historial_asistencias = historial.filter(
            (h) => !(h.fecha === fecha && horasActivas.has(h.hora) && h.estado === 'ausente_avisado' && !h.descontada)
          );
        }

        // Registrar si no hubo descuento real para no inflar +1 al revertir (BUG-021)
        if (clasesRestantes <= 0) {
          updateData.feriados_sin_descuento = [...feriadosSinDescuento, fecha];
        }

        operations.push({
          type: 'update',
          ref: userDoc.ref,
          data: updateData
        });

        const notifRef = doc(collection(db, 'estudios', estudioId, 'notificaciones'));
        const [y, m, d] = fecha.split('-');
        operations.push({
          type: 'set',
          ref: notifRef,
          data: {
            usuarioId: userDoc.id,
            tipo: 'feriado',
            titulo: 'Día Feriado Declarado',
            mensaje: `Se declaró feriado el día ${d}/${m}/${y}. La clase queda suspendida.`,
            leida: false,
            fecha: new Date().toISOString()
          }
        });
      }
    });

    await commitBatchedOperations(db, operations);
    return { success: true };
  } catch (error) {
    console.error('Error al declarar feriado:', error);
    return { success: false, error: error.message };
  }
};

/**
 * Borra un feriado declarado en el estudio y devuelve la clase a los alumnos afectados.
 */
export const borrarFeriado = async (db, estudioId, fecha) => {
  try {
    if (!isValidEstudioId(estudioId)) {
      return { success: false, error: 'ID de estudio inválido.' };
    }
    if (!isValidIsoDate(fecha)) {
      return { success: false, error: 'Formato de fecha inválido. Debe ser YYYY-MM-DD.' };
    }

    const estudioSnap = await getDoc(doc(db, 'estudios', estudioId));
    if (!estudioSnap.exists() || estudioSnap.data()?.activo === false) {
      return { success: false, error: 'El estudio se encuentra temporalmente inactivo.' };
    }

    const feriadoRef = doc(db, 'estudios', estudioId, 'feriados', fecha);
    const feriadoSnap = await getDoc(feriadoRef);

    if (!feriadoSnap.exists()) {
      return { success: false, error: 'El feriado no existe o ya fue eliminado.' };
    }

    const [year, month, day] = fecha.split('-').map(Number);
    const operations = [{ type: 'delete', ref: feriadoRef }];

    // Buscar solo alumnos ACTIVOS de ESTE estudio que "disfrutaron" este feriado (BUG-024)
    const q = query(
      collection(db, 'estudios', estudioId, 'usuarios'),
      where('rol', '==', 'alumno'),
      where('estado', '==', 'activo')
    );
    const querySnapshot = await getDocs(q);

    querySnapshot.forEach((userDoc) => {
      const data = userDoc.data();
      const feriadosDisfrutados = data.feriados_disfrutados || [];

      if (feriadosDisfrutados.includes(fecha)) {
        const feriadosSinDescuento = data.feriados_sin_descuento || [];
        const fueSinDescuento = feriadosSinDescuento.includes(fecha);
        const clasesRestantes = data.clases_restantes || 0;

        // Solo restaurar +1 si efectivamente se descontó en el ciclo vigente y sin exceder el plan (BUG-021 / BUG-040)
        const clasesRestauradas = fueSinDescuento
          ? clasesRestantes
          : (typeof data.plan === 'number' && data.plan > 0
              ? Math.min(data.plan, clasesRestantes + 1)
              : clasesRestantes + 1);

        const updateData = {
          feriados_disfrutados: feriadosDisfrutados.filter((f) => f !== fecha),
          clases_restantes: clasesRestauradas
        };

        if (fueSinDescuento) {
          updateData.feriados_sin_descuento = feriadosSinDescuento.filter((f) => f !== fecha);
        }

        const mensajeNotif = `El feriado del ${day}/${month}/${year} ha sido cancelado y tu calendario ha vuelto a la normalidad. Se ha restaurado tu clase del abono.`;

        operations.push({
          type: 'update',
          ref: userDoc.ref,
          data: updateData
        });

        const notifRef = doc(collection(db, 'estudios', estudioId, 'notificaciones'));
        operations.push({
          type: 'set',
          ref: notifRef,
          data: {
            usuarioId: userDoc.id,
            tipo: 'feriado_revertido',
            titulo: 'Feriado Cancelado',
            mensaje: mensajeNotif,
            leida: false,
            fecha: new Date().toISOString()
          }
        });
      }
    });

    await commitBatchedOperations(db, operations);
    return { success: true };
  } catch (error) {
    console.error('Error al borrar feriado:', error);
    return { success: false, error: error.message };
  }
};

// ============================================================================
// OPERACIONES ENCAPSULADAS PARA LA UI (DESACOPLAMIENTO DE FIRESTORE)
// ============================================================================

/**
 * Obtiene los IDs ('YYYY-MM-DD') de los feriados del estudio.
 */
export const obtenerFeriados = async (db, estudioId) => {
  if (!isValidEstudioId(estudioId)) return [];
  const snap = await getDocs(collection(db, 'estudios', estudioId, 'feriados'));
  return snap.docs.map((d) => d.id);
};

/**
 * Obtiene los documentos completos de feriados del estudio ordenados por fecha descendente.
 */
export const obtenerFeriadosDetalle = async (db, estudioId) => {
  if (!isValidEstudioId(estudioId)) return [];
  const q = query(collection(db, 'estudios', estudioId, 'feriados'), orderBy('fecha', 'desc'));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
};

/**
 * Suscribe en tiempo real a los IDs de feriados del estudio.
 */
export const suscribirFeriados = (db, estudioId, onData, onError) => {
  if (!isValidEstudioId(estudioId)) {
    onData([]);
    return () => {};
  }
  return onSnapshot(
    collection(db, 'estudios', estudioId, 'feriados'),
    (snap) => {
      onData(snap.docs.map((d) => d.id));
    },
    (error) => {
      console.error('Error escuchando feriados:', error);
      if (onError) onError(error);
    }
  );
};

/**
 * Obtiene el historial de pagos de un alumno dentro de su estudio (descendente por fecha).
 */
export const obtenerPagosAlumno = async (db, estudioId, alumnoId) => {
  if (!isValidEstudioId(estudioId) || !alumnoId) return [];
  const q = query(
    collection(db, 'estudios', estudioId, 'pagos_historial'),
    where('alumnoId', '==', alumnoId)
  );
  const snap = await getDocs(q);
  const pagos = snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((p) => p.estado !== 'anulado');
  pagos.sort((a, b) => new Date(b.fecha_pago) - new Date(a.fecha_pago));
  return pagos;
};

/**
 * Actualiza las observaciones/notas de pago de un alumno dentro del estudio.
 */
export const actualizarNotaPagoAlumno = async (db, estudioId, alumnoId, observaciones) => {
  if (!isValidEstudioId(estudioId) || !alumnoId) {
    return { success: false, error: 'Parámetros inválidos.' };
  }
  try {
    const userRef = doc(db, 'estudios', estudioId, 'usuarios', alumnoId);
    await updateDoc(userRef, { observaciones_pago: observaciones || '' });
    return { success: true };
  } catch (error) {
    console.error('Error guardando nota del alumno:', error);
    return { success: false, error: error.message };
  }
};

/**
 * Valida reglas de negocio para asignación de turnos fijos dentro de un estudio:
 * estudio activo, plan 4/8/12, cantidad máxima por plan (plan/4), horarios válidos del estudio,
 * sin duplicados y respetando max_camillas entre alumnos y pre-registros activos.
 */
const validarTurnosYCupoEstudio = async (
  db,
  estudioId,
  { plan, turnos_fijos, excluirId = null, exigirAlMenosUno = true }
) => {
  if (![4, 8, 12].includes(plan)) {
    return { valid: false, error: 'Plan inválido. Debe ser 4, 8 o 12 clases.' };
  }
  if (!Array.isArray(turnos_fijos)) {
    return { valid: false, error: 'Lista de turnos fijos inválida.' };
  }
  if (exigirAlMenosUno && turnos_fijos.length === 0) {
    return { valid: false, error: 'Debés seleccionar al menos un horario fijo.' };
  }

  const maxTurnosPlan = plan / 4;
  if (turnos_fijos.length > maxTurnosPlan) {
    return {
      valid: false,
      error: `El plan de ${plan} clases permite como máximo ${maxTurnosPlan} turno(s) fijo(s) por semana.`
    };
  }

  const estudioSnap = await getDoc(doc(db, 'estudios', estudioId));
  if (!estudioSnap.exists() || estudioSnap.data()?.activo === false) {
    return { valid: false, error: 'El estudio se encuentra temporalmente inactivo.' };
  }

  const estData = estudioSnap.data() || {};
  const maxCamillas =
    Number.isInteger(estData.max_camillas) && estData.max_camillas >= 1
      ? estData.max_camillas
      : 8;
  const horariosPorDia =
    estData.horarios_por_dia && Object.keys(estData.horarios_por_dia).length > 0
      ? estData.horarios_por_dia
      : HORARIOS_POR_DIA;

  const normalizados = [];
  const clavesVistas = new Set();

  for (const t of turnos_fijos) {
    if (!t || typeof t.dia !== 'string' || typeof t.hora !== 'string') {
      return { valid: false, error: 'Cada turno fijo debe indicar día y hora válidos.' };
    }
    const dia = t.dia.trim();
    const hora = t.hora.trim();
    const horasDelDia = horariosPorDia[dia];
    if (!Array.isArray(horasDelDia) || !horasDelDia.includes(hora)) {
      return { valid: false, error: `El horario ${dia} ${hora} no está disponible en este estudio.` };
    }
    const clave = `${dia}-${hora}`;
    if (clavesVistas.has(clave)) {
      return { valid: false, error: `El horario ${dia} ${hora} está duplicado.` };
    }
    clavesVistas.add(clave);
    normalizados.push({ dia, hora });
  }

  if (normalizados.length === 0) {
    return { valid: true, turnosNormalizados: [] };
  }

  // Contar ocupación actual en usuarios activos y pre_registros activos (excluyendo al propio alumno si edita)
  const [usersSnap, preSnap] = await Promise.all([
    getDocs(
      query(
        collection(db, 'estudios', estudioId, 'usuarios'),
        where('rol', '==', 'alumno'),
        where('estado', '==', 'activo')
      )
    ),
    getDocs(collection(db, 'estudios', estudioId, 'pre_registros'))
  ]);

  const ocupacion = {};
  const sumarTurnos = (listaTurnos) => {
    (listaTurnos || []).forEach((tf) => {
      if (tf?.dia && tf?.hora) {
        const k = `${tf.dia}-${tf.hora}`;
        ocupacion[k] = (ocupacion[k] || 0) + 1;
      }
    });
  };

  usersSnap.forEach((d) => {
    if (excluirId && d.id === excluirId) return;
    const u = d.data();
    if (u.estado === 'inactivo') return;
    sumarTurnos(u.turnos_fijos || u.turnosFijos);
  });

  preSnap.forEach((d) => {
    if (excluirId && d.id === excluirId) return;
    const p = d.data();
    if (p.estado === 'inactivo') return;
    if (p.rol && p.rol !== 'alumno') return;
    sumarTurnos(p.turnos_fijos || p.turnosFijos);
  });

  for (const t of normalizados) {
    const k = `${t.dia}-${t.hora}`;
    if ((ocupacion[k] || 0) >= maxCamillas) {
      return {
        valid: false,
        error: `El horario ${t.dia} ${t.hora} ya alcanzó el cupo máximo de ${maxCamillas} camillas.`
      };
    }
  }

  return { valid: true, turnosNormalizados: normalizados };
};

/**
 * Actualiza los turnos fijos y plan de un alumno o pre-registro dentro del estudio.
 */
export const actualizarHorariosAlumno = async (
  db,
  estudioId,
  alumnoId,
  { turnos_fijos, plan, isPreRegistro = false }
) => {
  if (!isValidEstudioId(estudioId) || !alumnoId) {
    return { success: false, error: 'Parámetros inválidos.' };
  }

  try {
    const validacion = await validarTurnosYCupoEstudio(db, estudioId, {
      plan,
      turnos_fijos,
      excluirId: alumnoId,
      exigirAlMenosUno: true
    });
    if (!validacion.valid) {
      return { success: false, error: validacion.error };
    }

    const coleccion = isPreRegistro ? 'pre_registros' : 'usuarios';
    const userRef = doc(db, 'estudios', estudioId, coleccion, alumnoId);
    await updateDoc(userRef, {
      turnos_fijos: validacion.turnosNormalizados,
      plan
    });
    return { success: true };
  } catch (error) {
    console.error('Error al actualizar horarios:', error);
    return { success: false, error: error.message };
  }
};

/**
 * Crea un pre-registro (invitación) de alumno o profesor dentro de estudios/{estudioId}/pre_registros/{email}.
 */
export const crearPreRegistro = async (db, estudioId, datos) => {
  if (!isValidEstudioId(estudioId)) {
    return { success: false, error: 'ID de estudio inválido.' };
  }
  if (!datos || typeof datos.nombre !== 'string' || !datos.nombre.trim() || typeof datos.email !== 'string' || !datos.email.trim()) {
    return { success: false, error: 'Nombre y email son obligatorios.' };
  }

  const emailId = datos.email.trim().toLowerCase();
  if (!EMAIL_BASICO_REGEX.test(emailId)) {
    return { success: false, error: 'El formato del email es inválido.' };
  }

  const rol = datos.rol || 'alumno';
  if (!['alumno', 'admin', 'superadmin'].includes(rol)) {
    return { success: false, error: 'Rol de pre-registro inválido.' };
  }

  try {
    const estudioSnap = await getDoc(doc(db, 'estudios', estudioId));
    if (!estudioSnap.exists() || estudioSnap.data()?.activo === false) {
      return { success: false, error: 'El estudio se encuentra temporalmente inactivo.' };
    }

    const preRegistroRef = doc(db, 'estudios', estudioId, 'pre_registros', emailId);
    const existingPreSnap = await getDoc(preRegistroRef);
    if (existingPreSnap.exists()) {
      return { success: false, error: 'Ya existe una invitación pendiente para este email.' };
    }

    const existingUsersSnap = await getDocs(
      query(collection(db, 'estudios', estudioId, 'usuarios'), where('email', '==', emailId))
    );
    if (!existingUsersSnap.empty) {
      return { success: false, error: 'Este email ya pertenece a un usuario registrado en el estudio.' };
    }

    const docData = {
      nombre: datos.nombre.trim(),
      email: emailId,
      telefono: (datos.telefono || '').trim(),
      rol,
      estado: 'activo',
      fecha_registro: new Date().toISOString()
    };

    if (rol === 'alumno') {
      const planFinal = datos.plan === undefined ? 8 : datos.plan;
      const turnosInput = Array.isArray(datos.turnos_fijos) ? datos.turnos_fijos : [];
      const validacion = await validarTurnosYCupoEstudio(db, estudioId, {
        plan: planFinal,
        turnos_fijos: turnosInput,
        exigirAlMenosUno: false
      });
      if (!validacion.valid) {
        return { success: false, error: validacion.error };
      }
      docData.plan = planFinal;
      docData.turnos_fijos = validacion.turnosNormalizados;
    }

    await setDoc(preRegistroRef, docData);
    return { success: true, emailId };
  } catch (error) {
    console.error('Error al crear pre-registro:', error);
    return { success: false, error: error.message };
  }
};
