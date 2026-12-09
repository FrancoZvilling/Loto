// Fuente única de verdad para la grilla horaria del estudio (BUG-028)
export const HORARIOS_POR_DIA = {
  'Lunes':     ['08:00', '09:00', '10:00', '11:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00'],
  'Martes':    ['08:00', '09:00', '10:00', '11:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00'],
  'Miércoles': ['08:00', '09:00', '10:00', '11:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00'],
  'Jueves':    ['08:00', '09:00', '10:00', '11:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00'],
  'Viernes':   ['08:00', '09:00', '10:00', '11:00', '15:00', '18:00', '19:00', '20:00'],
};

const ORDEN_DIAS_SEMANA = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

/**
 * Construye la grilla maestra dinámica a partir de la configuración del estudio actual.
 */
export const construirGrillaMaestra = (estudioActual) => {
  const horariosConfig =
    estudioActual?.horarios_por_dia && typeof estudioActual.horarios_por_dia === 'object'
      ? estudioActual.horarios_por_dia
      : HORARIOS_POR_DIA;
  const maxCamillas =
    Number.isInteger(estudioActual?.max_camillas) && estudioActual.max_camillas > 0
      ? estudioActual.max_camillas
      : 8;

  return ORDEN_DIAS_SEMANA
    .filter((dia) => Array.isArray(horariosConfig[dia]) && horariosConfig[dia].length > 0)
    .map((dia) => ({
      dia,
      horarios: [...horariosConfig[dia]]
        .sort((a, b) => a.localeCompare(b))
        .map((hora) => ({
          hora,
          lugares_disponibles: maxCamillas
        }))
    }));
};

const isValidIsoDate = (fecha) => {
  if (typeof fecha !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return false;
  const [y, m, d] = fecha.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};

/**
 * Calcula el estado de pago y los días restantes en calendario Argentina (UTC-3),
 * sin desfases por huso horario local ni redondeos erróneos.
 * @param {string|null|undefined} vencimientoPago - Fecha en formato 'YYYY-MM-DD'
 * @returns {{ estado: 'pagado'|'pendiente'|'vencido', diasRestantes: number, isVencido: boolean }}
 */
export const calcularEstadoPago = (vencimientoPago) => {
  // Validación estricta de fecha calendario real (evita rollover de 2026-02-31 o 2026-15-45) (BUG-046)
  if (!isValidIsoDate(vencimientoPago)) {
    return { estado: 'vencido', diasRestantes: -1, isVencido: true };
  }

  const argNow = new Date(Date.now() - (3 * 3600000));
  const hoyUtcMs = Date.UTC(argNow.getUTCFullYear(), argNow.getUTCMonth(), argNow.getUTCDate());

  const [y, m, d] = vencimientoPago.split('-').map(Number);
  const vencUtcMs = Date.UTC(y, m - 1, d);
  if (Number.isNaN(vencUtcMs)) {
    return { estado: 'vencido', diasRestantes: -1, isVencido: true };
  }

  const diasRestantes = Math.round((vencUtcMs - hoyUtcMs) / (1000 * 60 * 60 * 24));

  let estado = 'vencido';
  if (diasRestantes > 5) estado = 'pagado';
  else if (diasRestantes >= 0) estado = 'pendiente';

  return {
    estado,
    diasRestantes,
    isVencido: diasRestantes < 0
  };
};

/**
 * Genera la agenda real y proyectada de un usuario específico.
 * Combina sus turnos fijos y excluye cancelaciones o feriados.
 * @param {Object} userData - Datos del usuario desde Firebase
 * @param {number} diasHaciaFuturo - Días a proyectar (por defecto 14)
 * @returns {Array} - Array de objetos turno listos para UI
 */
export const generarAgendaUsuario = (userData, diasHaciaFuturo = 14, feriadosActivos = [], limitByClasses = false) => {
  if (!userData || userData.estado === 'inactivo') return [];

  let venc = null;
  // Validar vencimiento_pago estricto; fechas corruptas o imposibles se tratan como vencidas (BUG-046)
  if (isValidIsoDate(userData.vencimiento_pago)) {
    venc = new Date(userData.vencimiento_pago + 'T12:00:00Z');
    // Normalizamos el vencimiento a medianoche para comparaciones
    venc.setHours(0, 0, 0, 0);
  }

  const d = new Date();
  const utc = d.getTime() + (d.getTimezoneOffset() * 60000);
  const argDate = new Date(utc + (3600000 * -3)); // UTC-3 (Argentina)
  argDate.setHours(0, 0, 0, 0);

  const diasMapLargo = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
  
  const agenda = [];
  let clasesEncontradas = 0;
  const clasesObjetivo = Math.max(0, userData.clases_restantes || 0);
  const maxDias = limitByClasses ? 60 : diasHaciaFuturo;

  // Recorrer los próximos días
  for (let i = 0; i <= maxDias; i++) {
    const checkDate = new Date(argDate);
    checkDate.setDate(argDate.getDate() + i);

    const diaSemanaNombre = diasMapLargo[checkDate.getDay()];
    const fechaIsoString = `${checkDate.getFullYear()}-${String(checkDate.getMonth() + 1).padStart(2, '0')}-${String(checkDate.getDate()).padStart(2, '0')}`;
    const esHoy = i === 0;
    const esManana = i === 1;
    const diaMes = `${checkDate.getDate()}/${checkDate.getMonth() + 1}`;
    const etiquetaDia = esHoy ? 'Hoy' : esManana ? 'Mañana' : `${diaSemanaNombre} ${diaMes}`;

    // Buscar si tiene un turno fijo este día de la semana
    const turnos = userData.turnos_fijos || userData.turnosFijos || [];
    const turnosFijosHoy = turnos.filter(t => t.dia === diaSemanaNombre);

    turnosFijosHoy.forEach(fijo => {
      const idTurnoUnico = `${fechaIsoString}_${fijo.hora}`;
      
      // Si está en la lista de canceladas, lo saltamos (fue borrado)
      if (userData.clases_canceladas?.includes(idTurnoUnico)) {
        return;
      }

      // Si el día fue feriado (ya sea guardado históricamente o en la lista activa global)
      if (userData.feriados_disfrutados?.includes(fechaIsoString) || feriadosActivos.includes(fechaIsoString)) {
        if (limitByClasses && clasesEncontradas >= clasesObjetivo && !esHoy) {
          return;
        }
        agenda.push({
          id: idTurnoUnico,
          fechaOriginal: fijo.dia,
          fechaIsoString: fechaIsoString,
          fecha: etiquetaDia,
          fechaPura: checkDate,
          hora: fijo.hora,
          tipo: 'Fijo',
          isPresente: false,
          isAusente: false,
          estadoEspecial: 'feriado',
          isCancelado: true
        });
        return;
      }

      // Chequear si hay historial marcado real (presente/ausente)
      const registroHistorial = userData.historial_asistencias?.find(h => h.fecha === fechaIsoString && h.hora === fijo.hora);

      const isAvisado = registroHistorial?.estado === 'ausente_avisado';
      const isPresente = registroHistorial?.estado === 'presente';
      const isAusenteDefinitivo = registroHistorial?.estado === 'ausente';

      // En modo limitado por clases, acotar turnos fijos pendientes al saldo disponible (BUG-025 / BUG-026)
      if (limitByClasses && !isPresente && !isAusenteDefinitivo) {
        if (clasesEncontradas >= clasesObjetivo) {
          return;
        }
        clasesEncontradas++;
      }

      // Verificamos si esta clase específica cae después de su fecha de vencimiento
      const isClaseVencida = !venc || checkDate.getTime() > venc.getTime();

      agenda.push({
        id: idTurnoUnico,
        fechaOriginal: fijo.dia,
        fechaIsoString: fechaIsoString,
        fecha: etiquetaDia,
        fechaPura: checkDate, // para ordenamiento duro
        hora: fijo.hora,
        tipo: 'Fijo',
        isPresente: isPresente,
        isAusente: isAusenteDefinitivo,
        estadoEspecial: isClaseVencida ? 'ausente_pago' : null,
        isCancelado: isAvisado // Muestra el badge "Falta con Aviso"
      });
    });
  }

  // Ordenar cronológicamente (respetando horas y minutos) (BUG-029)
  agenda.sort((a, b) => {
    if (a.fechaPura.getTime() !== b.fechaPura.getTime()) {
      return a.fechaPura.getTime() - b.fechaPura.getTime();
    }
    return a.hora.localeCompare(b.hora);
  });

  return agenda;
};
