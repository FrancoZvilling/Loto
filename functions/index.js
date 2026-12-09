const { onDocumentCreated } = require('firebase-functions/v2/firestore');
const { setGlobalOptions } = require('firebase-functions/v2');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getMessaging } = require('firebase-admin/messaging');
const { sendWhatsAppMessage, getStudioWhatsAppCredentials } = require('./wasender');

initializeApp();
setGlobalOptions({ region: 'southamerica-east1' });

/**
 * Trigger multi-estudio: envía notificaciones Push (FCM) únicamente a usuarios activos
 * dentro del mismo estudio (estudios/{estudioId}/usuarios), deduplicando tokens.
 */
exports.sendPushNotification = onDocumentCreated(
  'estudios/{estudioId}/notificaciones/{docId}',
  async (event) => {
    const snap = event.data;
    if (!snap) return;

    const estudioId = event.params.estudioId;
    const data = snap.data();
    if (!estudioId || !data) return;

    try {
      const db = getFirestore();
      const estudioRef = db.collection('estudios').doc(estudioId);
      const estudioSnap = await estudioRef.get();
      if (!estudioSnap.exists || estudioSnap.data()?.activo !== true) {
        console.log(`[Push] Estudio ${estudioId} inexistente o pausado — omitiendo envío.`);
        return;
      }

      const usuariosCol = estudioRef.collection('usuarios');
      const tokens = [];

      if (data.usuarioId === 'admin') {
        const superadminSnap = await usuariosCol
          .where('rol', '==', 'superadmin')
          .get();

        if (!superadminSnap.empty) {
          superadminSnap.forEach((docSnap) => {
            const user = docSnap.data();
            // Excluir usuarios archivados/inactivos (BUG-047)
            if (user.estado !== 'inactivo' && user.fcmToken) tokens.push(user.fcmToken);
          });
        }

        // Si es una inasistencia, también se la enviamos a los profesores activos (admin) de ESTE estudio
        if (data.tipo === 'inasistencia') {
          const adminSnap = await usuariosCol
            .where('rol', '==', 'admin')
            .get();
          if (!adminSnap.empty) {
            adminSnap.forEach((docSnap) => {
              const user = docSnap.data();
              if (user.estado !== 'inactivo' && user.fcmToken) tokens.push(user.fcmToken);
            });
          }
        }
      } else if (data.usuarioId) {
        const userDoc = await usuariosCol.doc(data.usuarioId).get();
        if (userDoc.exists) {
          const user = userDoc.data();
          if (user.estado !== 'inactivo' && user.fcmToken) tokens.push(user.fcmToken);
        }
      }

      // Deduplicar tokens FCM para evitar envíos duplicados al mismo dispositivo (BUG-034)
      const uniqueTokens = [...new Set(tokens)];

      if (uniqueTokens.length === 0) {
        console.log(`[Push] Sin tokens FCM activos para estudio=${estudioId}, destino=${data.usuarioId}.`);
        return;
      }

      const payload = {
        data: {
          title: data.titulo || 'Nueva Notificación',
          body: (data.mensaje || 'Tienes una nueva notificación en el sistema.').replace(/\*\*/g, ''),
          tipo: data.tipo || 'info',
          estudioId: estudioId
        }
      };

      const response = await getMessaging().sendEachForMulticast({
        tokens: uniqueTokens,
        data: payload.data
      });
      console.log(`[Push] Estudio ${estudioId} — notificaciones enviadas:`, response.successCount);
    } catch (error) {
      console.error(`[Push] Error enviando notificación en estudio ${estudioId}:`, error);
    }
  }
);

/**
 * Trigger multi-estudio al registrar un pago en estudios/{estudioId}/pagos_historial/{docId}.
 * Si el estudio tiene WhatsApp habilitado y credenciales configuradas, envía confirmación
 * y registra log idempotente en estudios/{estudioId}/whatsapp_logs.
 */
exports.onPagoRegistradoWhatsApp = onDocumentCreated(
  'estudios/{estudioId}/pagos_historial/{docId}',
  async (event) => {
    const snap = event.data;
    if (!snap) return;

    const estudioId = event.params.estudioId;
    const pago = snap.data();
    if (!estudioId || !pago || !pago.alumnoId) return;

    try {
      const db = getFirestore();
      const estudioRef = db.collection('estudios').doc(estudioId);
      const estudioSnap = await estudioRef.get();
      if (!estudioSnap.exists || estudioSnap.data()?.activo !== true) {
        return;
      }

      const estudio = estudioSnap.data();
      const creds = await getStudioWhatsAppCredentials(db, estudioId, estudio);
      if (!creds) {
        // WhatsApp deshabilitado o sin API key configurada para este estudio — omitir limpiamente
        return;
      }

      const userDoc = await estudioRef.collection('usuarios').doc(pago.alumnoId).get();
      if (!userDoc.exists) return;

      const user = userDoc.data();
      if (user.estado === 'inactivo' || !user.telefono) {
        return;
      }

      // Idempotencia por estudio y comprobante (BUG-032)
      const logId = `pago_${event.params.docId}`;
      const logRef = estudioRef.collection('whatsapp_logs').doc(logId);
      const logSnap = await logRef.get();
      if (logSnap.exists && logSnap.data()?.exito === true) {
        console.log(`[Pago WP] Ya se envió comprobante para pago ${event.params.docId} en estudio ${estudioId}`);
        return;
      }

      const primerNombre = (user.nombre || pago.alumnoNombre || 'Hola').trim().split(' ')[0];
      const nombreEstudio = estudio.nombre || 'tu estudio de Pilates';

      let fechaVencArg = pago.vencimiento_otorgado || '';
      if (fechaVencArg.includes('-')) {
        const parts = fechaVencArg.split('-');
        if (parts.length === 3) fechaVencArg = `${parts[2]}-${parts[1]}-${parts[0]}`;
      }

      const montoFormateado = (pago.monto || 0).toLocaleString('es-AR');

      const mensaje = `¡Muchas gracias por tu pago, ${primerNombre}! 🌸\n\nRegistramos con éxito tu abono de $${montoFormateado}.\nTus clases se han renovado y tu próximo vencimiento será el ${fechaVencArg}.\n\n¡Nos vemos en ${nombreEstudio}!`;

      const res = await sendWhatsAppMessage(user.telefono, mensaje, creds);

      await logRef.set({
        estudioId,
        usuarioId: pago.alumnoId,
        pagoId: event.params.docId,
        nombre: user.nombre || pago.alumnoNombre || '',
        telefono: user.telefono,
        tipo: 'pago_recibido',
        timestamp: new Date().toISOString(),
        exito: res.success,
        error: res.error || null
      });
    } catch (error) {
      console.error(`[Pago WP] Error en estudio ${estudioId}:`, error);
    }
  }
);

Object.assign(exports, require('./cron.js'));
Object.assign(exports, require('./callables.js'));
