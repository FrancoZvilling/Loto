const { onSchedule } = require('firebase-functions/v2/scheduler');
const { getFirestore } = require('firebase-admin/firestore');
const { sendWhatsAppMessage, getStudioWhatsAppCredentials } = require('./wasender');

const isValidIsoDate = (fecha) => {
  if (typeof fecha !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return false;
  const [y, m, d] = fecha.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};

/**
 * Escribe operaciones en Firestore particionadas en lotes <= 450 para evitar el límite de 500 ops por batch (BUG-048).
 */
const commitBatchedOperations = async (db, operations, maxOpsPerBatch = 450) => {
  for (let i = 0; i < operations.length; i += maxOpsPerBatch) {
    const chunk = operations.slice(i, i + maxOpsPerBatch);
    const batch = db.batch();
    for (const op of chunk) {
      if (op.type === 'update') {
        batch.update(op.ref, op.data);
      } else if (op.type === 'delete') {
        batch.delete(op.ref);
      } else {
        batch.set(op.ref, op.data);
      }
    }
    await batch.commit();
  }
};

const commitBatchedSets = async (db, items, maxOpsPerBatch = 450) => {
  return commitBatchedOperations(
    db,
    items.map((item) => ({ type: 'set', ref: item.ref, data: item.data })),
    maxOpsPerBatch
  );
};

/**
 * Cron diario (9:00 AM ARG): recordatorios de vencimiento (7d, 3d, 0d) por estudio activo.
 * Aísla totalmente precios, alias, nombre, notificaciones y logs de WhatsApp por estudio.
 */
exports.dailyPaymentReminders = onSchedule({
  schedule: '0 9 * * *',
  timeZone: 'America/Argentina/Buenos_Aires'
}, async () => {
  const db = getFirestore();
  const hoyUtc3 = new Date(Date.now() - (3 * 3600000));
  hoyUtc3.setUTCHours(0, 0, 0, 0);
  const hoyStr = `${hoyUtc3.getUTCFullYear()}-${String(hoyUtc3.getUTCMonth() + 1).padStart(2, '0')}-${String(hoyUtc3.getUTCDate()).padStart(2, '0')}`;

  try {
    const estudiosSnap = await db.collection('estudios')
      .where('activo', '==', true)
      .get();

    for (const estudioDoc of estudiosSnap.docs) {
      const estudioId = estudioDoc.id;
      const estudio = estudioDoc.data() || {};
      const estudioRef = estudioDoc.ref;

      try {
        const nombreEstudio = estudio.nombre || 'tu estudio';
        const aliasBancario = (estudio.alias_bancario || '').trim();
        const precios = estudio.precios || { plan_4_clases: 0, plan_8_clases: 0, plan_12_clases: 0 };

        const usersSnap = await estudioRef.collection('usuarios')
          .where('rol', '==', 'alumno')
          .where('estado', '==', 'activo')
          .get();

        const notifOps = [];
        const wpQueue = [];

        for (const docSnap of usersSnap.docs) {
          const user = docSnap.data();
          if (!isValidIsoDate(user.vencimiento_pago)) continue;

          const venc = new Date(user.vencimiento_pago + 'T12:00:00Z');
          const vencUtc3 = new Date(venc.getTime() - (3 * 3600000));
          vencUtc3.setUTCHours(0, 0, 0, 0);

          const diffDays = Math.round((vencUtc3.getTime() - hoyUtc3.getTime()) / (1000 * 60 * 60 * 24));

          let titulo = null;
          let mensaje = null;
          let reminderType = null;
          let wpTexto = null;

          const primerNombre = (user.nombre || 'Hola').trim().split(' ')[0];
          const plan = user.plan || 8;
          const monto = (plan === 4 ? precios.plan_4_clases : (plan === 12 ? precios.plan_12_clases : precios.plan_8_clases)) || 0;
          const montoStr = monto.toLocaleString('es-AR');
          const aliasLine = aliasBancario ? `Alias para transferir: ${aliasBancario}` : 'Consultá los datos de transferencia en la app.';

          const parts = user.vencimiento_pago.split('-');
          const fechaVencArg = parts.length === 3 ? `${parts[2]}-${parts[1]}-${parts[0]}` : user.vencimiento_pago;

          if (diffDays === 7) {
            titulo = 'Aviso de Vencimiento';
            mensaje = 'Tu mes de clases vence en 1 semana. Recordá abonar para mantener tu cupo.';
            reminderType = '7d';
            wpTexto = `¡Hola, ${primerNombre}! Esperamos que estés disfrutando tus clases en ${nombreEstudio}. 🌸\n\nTe escribimos para recordarte que tu mes vence en una semana, el próximo ${fechaVencArg}.\n\nTu abono mensual (${plan} clases) es de $${montoStr}.\n\n${aliasLine}\n¡Muchas gracias!`;
          } else if (diffDays === 3) {
            titulo = 'Aviso de Vencimiento';
            mensaje = 'Tu mes de clases vence en 3 días.';
            reminderType = '3d';
            wpTexto = `¡Hola, ${primerNombre}! ¿Cómo estás? 🌸\n\nTe recordamos que tu cuota en ${nombreEstudio} vence en 3 días (${fechaVencArg}).\n\nEl valor para renovar tu plan de ${plan} clases es de $${montoStr}.\n${aliasLine}\n\nQuedamos a la espera de tu comprobante para mantener tu lugar reservado. ¡Te esperamos en clase!`;
          } else if (diffDays === 0) {
            titulo = 'Mes Vencido';
            mensaje = 'Tu mes de clases vence HOY. Por favor, regularizá tu pago para renovar tus clases.';
            reminderType = '0d';
            wpTexto = `¡Hola, ${primerNombre}! Te avisamos que tu mes de clases en ${nombreEstudio} vence HOY (${fechaVencArg}). 🌸\n\nRecordá que para poder continuar asistiendo y mantener tus turnos fijos asignados, es necesario regularizar la cuota correspondiente a tu plan de ${plan} clases ($${montoStr}).\n\n${aliasLine}\nPor favor, envianos el comprobante ni bien realices la transferencia para actualizar tu ficha. ¡Muchas gracias!`;
          }

          // 1. Notificación Push en la App con ID determinístico sin sobrescribir leida: true (BUG-033 / BUG-050)
          if (titulo && mensaje) {
            const notifId = `notif_pago_${docSnap.id}_${hoyStr}_${reminderType}`;
            const notifRef = estudioRef.collection('notificaciones').doc(notifId);
            const existingSnap = await notifRef.get();
            if (!existingSnap.exists) {
              notifOps.push({
                ref: notifRef,
                data: {
                  usuarioId: docSnap.id,
                  tipo: diffDays === 0 ? 'vencido' : 'vencimiento_proximo',
                  titulo,
                  mensaje,
                  leida: false,
                  fecha: new Date().toISOString()
                }
              });
            }
          }

          // 2. Cola de WhatsApp (solo se enviará si el estudio tiene WhatsApp habilitado y con clave)
          if (wpTexto && user.telefono) {
            wpQueue.push({
              uid: docSnap.id,
              nombre: user.nombre,
              telefono: user.telefono,
              texto: wpTexto,
              reminderType,
              hoyStr
            });
          }
        }

        // Aislar escritura de notificaciones Push (particionada <=450) para nunca abortar WhatsApp (BUG-048)
        if (notifOps.length > 0) {
          try {
            await commitBatchedSets(db, notifOps);
            console.log(`[Cron] Estudio ${estudioId}: se crearon ${notifOps.length} notificaciones push de pago.`);
          } catch (pushErr) {
            console.error(`[Cron] Estudio ${estudioId}: error guardando notificaciones push de pago:`, pushErr);
          }
        }

        // Procesar cola de WhatsApp solo si el estudio tiene WhatsApp habilitado y credenciales
        if (wpQueue.length > 0) {
          const creds = await getStudioWhatsAppCredentials(db, estudioId, estudio);
          if (creds) {
            console.log(`[Cron WP] Estudio ${estudioId}: procesando ${wpQueue.length} mensajes de WhatsApp...`);
            for (const item of wpQueue) {
              try {
                const logId = `${item.uid}_${item.hoyStr}_${item.reminderType}`;
                const logRef = estudioRef.collection('whatsapp_logs').doc(logId);
                const logSnap = await logRef.get();

                if (logSnap.exists && logSnap.data()?.exito === true) {
                  continue;
                }

                const res = await sendWhatsAppMessage(item.telefono, item.texto, creds);

                await logRef.set({
                  estudioId,
                  usuarioId: item.uid,
                  nombre: item.nombre,
                  telefono: item.telefono,
                  tipo: item.reminderType,
                  fecha: item.hoyStr,
                  timestamp: new Date().toISOString(),
                  exito: res.success,
                  error: res.error || null
                });

                await new Promise((resolve) => setTimeout(resolve, 1500));
              } catch (itemErr) {
                console.error(`[Cron WP] Estudio ${estudioId}: error enviando a ${item.nombre}:`, itemErr);
              }
            }
          }
        }
      } catch (studioErr) {
        console.error(`[Cron] Error procesando dailyPaymentReminders en estudio ${estudioId}:`, studioErr);
      }
    }
  } catch (error) {
    console.error('[Cron] Error general en dailyPaymentReminders:', error);
  }
});

/**
 * Cron cada 30 minutos: recordatorios de clase (2h, 4h, 24h) por estudio activo (solo turnos fijos).
 */
exports.hourlyClassReminders = onSchedule({
  schedule: '*/30 * * * *',
  timeZone: 'America/Argentina/Buenos_Aires'
}, async () => {
  const db = getFirestore();
  const utc3Time = new Date(Date.now() - (3 * 3600000));
  // Redondear al bloque de 30 min más cercano para tolerar jitter de Cloud Scheduler (BUG-030)
  const THIRTY_MIN_MS = 30 * 60 * 1000;
  const roundedUtc3Ms = Math.round(utc3Time.getTime() / THIRTY_MIN_MS) * THIRTY_MIN_MS;

  const getTarget = (hoursAhead) => {
    const t = new Date(roundedUtc3Ms + (hoursAhead * 3600000));
    const tDate = `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
    const tHour = `${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}`;
    return { t, tDate, tHour };
  };

  const tgt2 = getTarget(2);
  const tgt4 = getTarget(4);
  const tgt24 = getTarget(24);

  const diasMapLargo = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
  const t2DayStr = diasMapLargo[tgt2.t.getUTCDay()];
  const t4DayStr = diasMapLargo[tgt4.t.getUTCDay()];
  const t24DayStr = diasMapLargo[tgt24.t.getUTCDay()];

  const targets = [
    { type: '2h', date: tgt2.tDate, hour: tgt2.tHour, dayStr: t2DayStr, timeObj: tgt2.t },
    { type: '4h', date: tgt4.tDate, hour: tgt4.tHour, dayStr: t4DayStr, timeObj: tgt4.t },
    { type: '24h', date: tgt24.tDate, hour: tgt24.tHour, dayStr: t24DayStr, timeObj: tgt24.t }
  ];

  try {
    const estudiosSnap = await db.collection('estudios')
      .where('activo', '==', true)
      .get();

    for (const estudioDoc of estudiosSnap.docs) {
      const estudioId = estudioDoc.id;
      const estudioRef = estudioDoc.ref;

      try {
        const snapFeriados = await estudioRef.collection('feriados').get();
        const feriadosGlobales = snapFeriados.docs.map((d) => d.id);

        const usersSnap = await estudioRef.collection('usuarios')
          .where('rol', '==', 'alumno')
          .where('estado', '==', 'activo')
          .get();

        const notifOps = [];

        for (const docSnap of usersSnap.docs) {
          const user = docSnap.data();
          if (!isValidIsoDate(user.vencimiento_pago)) continue;

          const canceladas = user.clases_canceladas || [];
          const fijos = user.turnos_fijos || user.turnosFijos || [];
          const feriadosUser = user.feriados_disfrutados || [];
          const historial = user.historial_asistencias || [];
          const clasesRestantes = user.clases_restantes ?? 0;

          let vencDate = new Date(user.vencimiento_pago + 'T12:00:00Z');
          vencDate = new Date(vencDate.getTime() - (3 * 3600000));
          vencDate.setUTCHours(0, 0, 0, 0);
          if (Number.isNaN(vencDate.getTime())) continue;

          for (const t of targets) {
            const idClase = `${t.date}_${t.hour}`;

            const tDateOnly = new Date(t.timeObj.getTime());
            tDateOnly.setUTCHours(0, 0, 0, 0);
            if (tDateOnly.getTime() > vencDate.getTime()) continue;

            // Omitir si ya avisó inasistencia, ya dio presente o figura ausente (BUG-031)
            const yaRegistrado = historial.some((h) => h.fecha === t.date && h.hora === t.hour);
            if (yaRegistrado) continue;

            const esFijo = fijos.some((f) => f.dia === t.dayStr && f.hora === t.hour);
            const tieneClase =
              esFijo &&
              clasesRestantes > 0 &&
              !canceladas.includes(idClase) &&
              !feriadosGlobales.includes(t.date) &&
              !feriadosUser.includes(t.date);

            if (tieneClase) {
              let titulo = 'Recordatorio de Clase';
              let mensaje = '';

              if (t.type === '2h') {
                titulo = 'Asistencia Habilitada';
                mensaje = `Ya podés marcar el presente a tu clase de las ${t.hour} hs. ¡Te esperamos!`;
              } else if (t.type === '4h') {
                mensaje = `Recordá que tenés clase HOY a las ${t.hour} hs.`;
              } else if (t.type === '24h') {
                mensaje = `Recordá que tenés clase MAÑANA a las ${t.hour} hs.`;
              }

              const notifId = `notif_clase_${docSnap.id}_${idClase}_${t.type}`;
              const notifRef = estudioRef.collection('notificaciones').doc(notifId);
              // Preservar estado leida: true si el documento ya fue creado previamente (BUG-050)
              const existingSnap = await notifRef.get();
              if (!existingSnap.exists) {
                notifOps.push({
                  ref: notifRef,
                  data: {
                    usuarioId: docSnap.id,
                    tipo: 'clase',
                    titulo,
                    mensaje,
                    leida: false,
                    fecha: new Date().toISOString()
                  }
                });
              }
            }
          }
        }

        if (notifOps.length > 0) {
          await commitBatchedSets(db, notifOps);
          console.log(`[Cron] Estudio ${estudioId}: se crearon ${notifOps.length} recordatorios de clases.`);
        }
      } catch (studioErr) {
        console.error(`[Cron] Error en hourlyClassReminders para estudio ${estudioId}:`, studioErr);
      }
    }
  } catch (error) {
    console.error('[Cron] Error general en hourlyClassReminders:', error);
  }
});

/**
 * Barrido Automático de Inasistencias 100% en servidor (multi-estudio).
 * Corre cada hora a los :15 de Lunes a Sábado entre 09:15 y 23:15 (Argentina UTC-3).
 * Itera únicamente sobre estudios con activo == true.
 * Preserva: orden cronológico (i = 7 -> 0), límite inferior max(fecha_registro, ultimo_pago_timestamp),
 * respeto de vencimiento_pago, feriados propios del estudio en modo fail-closed,
 * minutos reales en +1h UTC-3, lotes <= 450 ops e idempotencia sin sobrescribir leida: true.
 */
exports.hourlyAbsenceSweep = onSchedule({
  schedule: '15 9-23 * * 1-6',
  timeZone: 'America/Argentina/Buenos_Aires'
}, async () => {
  const db = getFirestore();
  const ahoraMs = Date.now();
  const argDate = new Date(ahoraMs - (3 * 3600000));

  const currentHourDecimal = argDate.getUTCHours() + (argDate.getUTCMinutes() / 60);
  const diasMapLargo = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

  try {
    const estudiosSnap = await db.collection('estudios')
      .where('activo', '==', true)
      .get();

    for (const estudioDoc of estudiosSnap.docs) {
      const estudioId = estudioDoc.id;
      const estudioRef = estudioDoc.ref;

      // Cargar feriados propios del estudio en modo fail-closed: si falla, abortar SOLO este estudio sin penalizar
      let feriadosGlobales = [];
      try {
        const snapFeriados = await estudioRef.collection('feriados').get();
        feriadosGlobales = snapFeriados.docs.map((d) => d.id);
      } catch (feriadoErr) {
        console.error(`[Cron Sweep] Estudio ${estudioId}: error leyendo feriados — abortando estudio (fail-closed):`, feriadoErr);
        continue;
      }

      try {
        const usersSnap = await estudioRef.collection('usuarios')
          .where('rol', '==', 'alumno')
          .where('estado', '==', 'activo')
          .get();

        const operations = [];
        let modificaciones = 0;

        for (const docSnap of usersSnap.docs) {
          const usuario = docSnap.data();
          if (usuario.rol !== 'alumno' || usuario.estado === 'inactivo') continue;
          if (!isValidIsoDate(usuario.vencimiento_pago)) continue;

          const fechaRegistroDate = usuario.fecha_registro ? new Date(usuario.fecha_registro) : null;
          const tieneFechaRegistroValida = fechaRegistroDate && !Number.isNaN(fechaRegistroDate.getTime());
          const ultimoPagoMs = typeof usuario.ultimo_pago_timestamp === 'number' && Number.isFinite(usuario.ultimo_pago_timestamp)
            ? usuario.ultimo_pago_timestamp
            : null;
          const ultimoAjusteMs = typeof usuario.ultimo_ajuste_timestamp === 'number' && Number.isFinite(usuario.ultimo_ajuste_timestamp)
            ? usuario.ultimo_ajuste_timestamp
            : null;

          let limiteInferiorMs = null;
          if (tieneFechaRegistroValida) {
            limiteInferiorMs = fechaRegistroDate.getTime();
          }
          if (ultimoPagoMs !== null) {
            limiteInferiorMs = limiteInferiorMs === null ? ultimoPagoMs : Math.max(limiteInferiorMs, ultimoPagoMs);
          }
          if (ultimoAjusteMs !== null) {
            limiteInferiorMs = limiteInferiorMs === null ? ultimoAjusteMs : Math.max(limiteInferiorMs, ultimoAjusteMs);
          }

          let clasesRestantes = usuario.clases_restantes ?? 0;
          const historial = (usuario.historial_asistencias || []).map((h) => ({ ...h }));
          let userModified = false;
          const nuevasInasistencias = [];

          const turnosFijos = usuario.turnos_fijos || usuario.turnosFijos || [];
          const clasesCanceladas = usuario.clases_canceladas || [];
          const feriadosDisfrutados = usuario.feriados_disfrutados || [];

          // Chequear los últimos 7 días en orden cronológico (más antiguo primero: i=7 -> i=0)
          for (let i = 7; i >= 0; i--) {
            const iterDate = new Date(Date.UTC(
              argDate.getUTCFullYear(),
              argDate.getUTCMonth(),
              argDate.getUTCDate() - i
            ));

            const dayIndex = iterDate.getUTCDay();
            const iterStringLargo = diasMapLargo[dayIndex];
            const fechaIsoString = `${iterDate.getUTCFullYear()}-${String(iterDate.getUTCMonth() + 1).padStart(2, '0')}-${String(iterDate.getUTCDate()).padStart(2, '0')}`;

            // Omitir fechas posteriores al vencimiento del abono
            if (fechaIsoString > usuario.vencimiento_pago) continue;

            const clasesDelDia = turnosFijos
              .filter((t) => t.dia === iterStringLargo && typeof t.hora === 'string')
              .map((t) => ({ hora: t.hora }))
              .sort((a, b) => a.hora.localeCompare(b.hora));

            for (const clase of clasesDelDia) {
              // Omitir clases anteriores a la fecha/hora de registro o al último pago
              if (limiteInferiorMs !== null) {
                const classStartDate = new Date(`${fechaIsoString}T${clase.hora}:00-03:00`);
                if (!Number.isNaN(classStartDate.getTime()) && classStartDate.getTime() < limiteInferiorMs) {
                  continue;
                }
              }

              // Incluir minutos reales en el cálculo de +1h
              const [classHourPart, classMinPart] = clase.hora.split(':');
              const classStartDecimal = parseInt(classHourPart, 10) + ((parseInt(classMinPart, 10) || 0) / 60);

              let claseYaPaso = false;
              if (i === 0) {
                if (currentHourDecimal >= classStartDecimal + 1) {
                  claseYaPaso = true;
                }
              } else {
                claseYaPaso = true;
              }

              if (!claseYaPaso) continue;

              const idTurnoUnico = `${fechaIsoString}_${clase.hora}`;

              // Respetar feriados del estudio, feriados disfrutados y cancelaciones
              if (feriadosGlobales.includes(fechaIsoString)) continue;
              if (clasesCanceladas.includes(idTurnoUnico)) continue;
              if (feriadosDisfrutados.includes(fechaIsoString)) continue;

              const registroExistente = historial.find((h) => h.fecha === fechaIsoString && h.hora === clase.hora);

              if (registroExistente && registroExistente.estado === 'ausente_avisado' && !registroExistente.descontada) {
                // El alumno avisó con anticipación: efectivizar descuento con piso en 0 sin notificar
                registroExistente.estado = 'ausente';
                registroExistente.descontada = true;
                clasesRestantes = Math.max(0, clasesRestantes - 1);
                userModified = true;
              } else if (!registroExistente) {
                if (clasesRestantes > 0) {
                  historial.push({
                    fecha: fechaIsoString,
                    hora: clase.hora,
                    estado: 'ausente',
                    descontada: true,
                    motivo: 'automatico_cron',
                    timestamp: new Date().toISOString()
                  });

                  clasesRestantes = Math.max(0, clasesRestantes - 1);
                  userModified = true;
                  nuevasInasistencias.push({ fecha: fechaIsoString, hora: clase.hora, dia: iterStringLargo });
                }
              }
            }
          }

          if (userModified) {
            operations.push({
              type: 'update',
              ref: docSnap.ref,
              data: {
                clases_restantes: clasesRestantes,
                historial_asistencias: historial
              }
            });

            for (const inasistencia of nuevasInasistencias) {
              const [yy, mm, dd] = inasistencia.fecha.split('-');
              const fechaFormateada = `${dd}-${mm}-${yy}`;
              const horaSlug = inasistencia.hora.replace(':', '');
              const notifId = `notif_inasist_${docSnap.id}_${inasistencia.fecha}_${horaSlug}`;
              const notifRef = estudioRef.collection('notificaciones').doc(notifId);

              // Idempotencia: no duplicar notificación ni pisar leida: true
              const existingSnap = await notifRef.get();
              if (!existingSnap.exists) {
                operations.push({
                  type: 'set',
                  ref: notifRef,
                  data: {
                    usuarioId: docSnap.id,
                    tipo: 'inasistencia',
                    titulo: 'Inasistencia Automática',
                    mensaje: `Se ha registrado una inasistencia a tu clase del día ${inasistencia.dia} (${fechaFormateada}).`,
                    leida: false,
                    fecha: new Date().toISOString()
                  }
                });
              }
            }

            modificaciones++;
          }
        }

        if (operations.length > 0) {
          await commitBatchedOperations(db, operations);
          console.log(`[Cron Sweep] Estudio ${estudioId}: inasistencias automáticas aplicadas a ${modificaciones} alumnos.`);
        }
      } catch (studioErr) {
        console.error(`[Cron Sweep] Error procesando estudio ${estudioId}:`, studioErr);
      }
    }
  } catch (error) {
    console.error('[Cron Sweep] Error general en hourlyAbsenceSweep:', error);
  }
});
