import {
  collection,
  addDoc,
  deleteDoc,
  query,
  where,
  getDocs,
  updateDoc,
  doc,
  writeBatch,
  onSnapshot,
  serverTimestamp
} from 'firebase/firestore';
import { getToken, onMessage } from 'firebase/messaging';
import { messaging } from '../config/firebase';
import { isValidEstudioId } from './estudioService';

/**
 * Crea una notificación para un usuario específico dentro de un estudio.
 * @param {Object} db - Instancia de Firestore
 * @param {string} estudioId - ID del estudio (tenant)
 * @param {string} usuarioId - UID del alumno o 'admin'
 * @param {string} tipo - Tipo de notificación (ej: 'pago', 'inasistencia', 'feriado')
 * @param {string} titulo - Título de la notificación
 * @param {string} mensaje - Cuerpo del mensaje
 * @param {Object} batch - (Opcional) Instancia de writeBatch si se está usando una transacción/batch.
 */
export const crearNotificacion = async (db, estudioId, usuarioId, tipo, titulo, mensaje, batch = null) => {
  if (!isValidEstudioId(estudioId)) {
    throw new Error('estudioId inválido al crear notificación.');
  }

  const notificacionData = {
    usuarioId,
    tipo,
    titulo,
    mensaje,
    leida: false,
    fecha: new Date().toISOString(),
    timestamp: serverTimestamp()
  };

  try {
    const notifCol = collection(db, 'estudios', estudioId, 'notificaciones');
    if (batch) {
      const nuevaNotifRef = doc(notifCol);
      batch.set(nuevaNotifRef, notificacionData);
    } else {
      await addDoc(notifCol, notificacionData);
    }
  } catch (error) {
    console.error('Error al crear notificación:', error);
  }
};

/**
 * Marca todas las notificaciones de un usuario como leídas dentro de un estudio.
 * Particiona en lotes <= 450 para respetar el límite de 500 escrituras de Firestore.
 */
export const marcarNotificacionesLeidas = async (db, estudioId, usuarioId) => {
  if (!isValidEstudioId(estudioId) || !usuarioId) return;

  try {
    const q = query(
      collection(db, 'estudios', estudioId, 'notificaciones'),
      where('usuarioId', '==', usuarioId),
      where('leida', '==', false)
    );
    const snapshot = await getDocs(q);

    if (snapshot.empty) return;

    const docs = snapshot.docs;
    for (let i = 0; i < docs.length; i += 450) {
      const chunk = docs.slice(i, i + 450);
      const batch = writeBatch(db);
      chunk.forEach((docSnap) => {
        batch.update(docSnap.ref, { leida: true });
      });
      await batch.commit();
    }
  } catch (error) {
    console.error('Error al marcar notificaciones como leídas:', error);
  }
};

/**
 * Borra una notificación específica de un estudio.
 */
export const borrarNotificacion = async (db, estudioId, notifId) => {
  if (!isValidEstudioId(estudioId) || !notifId) return;

  try {
    const notifRef = doc(db, 'estudios', estudioId, 'notificaciones', notifId);
    await deleteDoc(notifRef);
  } catch (error) {
    console.error('Error al borrar notificación:', error);
  }
};

/**
 * Borra todas las notificaciones de un usuario dentro de un estudio.
 * Particiona en lotes <= 450 para respetar el límite de 500 escrituras de Firestore.
 */
export const borrarTodasLasNotificaciones = async (db, estudioId, usuarioId) => {
  if (!isValidEstudioId(estudioId) || !usuarioId) return;

  try {
    const q = query(
      collection(db, 'estudios', estudioId, 'notificaciones'),
      where('usuarioId', '==', usuarioId)
    );
    const snapshot = await getDocs(q);

    if (snapshot.empty) return;

    const docs = snapshot.docs;
    for (let i = 0; i < docs.length; i += 450) {
      const chunk = docs.slice(i, i + 450);
      const batch = writeBatch(db);
      chunk.forEach((docSnap) => {
        batch.delete(docSnap.ref);
      });
      await batch.commit();
    }
  } catch (error) {
    console.error('Error al borrar todas las notificaciones:', error);
  }
};

/**
 * Suscribe a las notificaciones en tiempo real de un usuario ('admin' o uid) dentro de un estudio.
 */
export const suscribirNotificacionesUsuario = (
  db,
  estudioId,
  usuarioId,
  onData,
  onError,
  options = {}
) => {
  if (!isValidEstudioId(estudioId) || !usuarioId) {
    onData([]);
    return () => {};
  }

  const q = query(
    collection(db, 'estudios', estudioId, 'notificaciones'),
    where('usuarioId', '==', usuarioId)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const notifs = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
      notifs.sort((a, b) => new Date(b.fecha) - new Date(a.fecha));
      const limit = options.limit;
      onData(typeof limit === 'number' && limit > 0 ? notifs.slice(0, limit) : notifs);
    },
    (error) => {
      console.error('Error escuchando notificaciones:', error);
      if (onError) onError(error);
    }
  );
};

/**
 * Suscribe a si existen notificaciones pendientes para 'admin' dentro de un estudio.
 */
export const suscribirTieneNotificacionesAdmin = (db, estudioId, onData, onError) => {
  if (!isValidEstudioId(estudioId)) {
    onData(false);
    return () => {};
  }

  const q = query(
    collection(db, 'estudios', estudioId, 'notificaciones'),
    where('usuarioId', '==', 'admin')
  );

  return onSnapshot(
    q,
    (snapshot) => {
      onData(!snapshot.empty);
    },
    (error) => {
      console.error('Error escuchando indicador de notificaciones admin:', error);
      if (onError) onError(error);
    }
  );
};

/**
 * Solicita permiso de notificaciones push (FCM) y guarda el token en el documento del usuario dentro de su estudio.
 * Seguro en navegadores sin soporte (ej. Safari iOS fuera de PWA instalada).
 */
export const requestPushNotificationPermission = async (db, estudioId, usuarioId) => {
  if (!messaging || !isValidEstudioId(estudioId) || !usuarioId) return;
  if (typeof window === 'undefined' || !('Notification' in window) || !('serviceWorker' in navigator)) {
    return;
  }
  const vapidKey = import.meta.env.VITE_FIREBASE_VAPID_KEY;
  if (!vapidKey) return;

  try {
    if (Notification.permission === 'denied') return;
    const permission = Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();
    if (permission === 'granted') {
      const token = await getToken(messaging, { vapidKey });
      if (token) {
        await updateDoc(doc(db, 'estudios', estudioId, 'usuarios', usuarioId), { fcmToken: token });
        console.log('FCM Token guardado');
      }
    }
  } catch (error) {
    console.warn('No se pudo activar notificaciones push en este dispositivo:', error?.message || error);
  }
};

/**
 * Limpia el token FCM del usuario al cerrar sesión para evitar recibir push de una cuenta anterior
 * si se cambia de usuario o estudio en el mismo dispositivo.
 */
export const limpiarPushTokenUsuario = async (db, estudioId, usuarioId) => {
  if (!isValidEstudioId(estudioId) || !usuarioId) return;
  try {
    await updateDoc(doc(db, 'estudios', estudioId, 'usuarios', usuarioId), { fcmToken: null });
  } catch {
    // Best-effort: no bloquear nunca el cierre de sesión si está offline o desactivado
  }
};

/**
 * Escucha notificaciones push recibidas mientras la app está abierta en primer plano.
 */
export const suscribirPushPrimerPlano = (onNotification) => {
  if (!messaging || typeof onNotification !== 'function') {
    return () => {};
  }
  try {
    return onMessage(messaging, (payload) => {
      const title = payload?.data?.title || payload?.notification?.title || 'LOTO';
      const body = payload?.data?.body || payload?.notification?.body || '';
      if (body || title) {
        onNotification({ title, body, data: payload?.data || {} });
      }
    });
  } catch (error) {
    console.warn('No se pudo suscribir a push en primer plano:', error?.message || error);
    return () => {};
  }
};
