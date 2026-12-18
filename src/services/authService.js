import { auth, db, functions } from '../config/firebase';
import {
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  setPersistence,
  browserLocalPersistence,
  browserSessionPersistence,
  sendPasswordResetEmail,
  updateProfile
} from 'firebase/auth';
import { doc, getDoc, updateDoc, deleteDoc, writeBatch } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { crearNotificacion } from './notificacionesService';
import { isValidEstudioId, normalizarEstudio } from './estudioService';

const googleProvider = new GoogleAuthProvider();

const buildNotInvitedError = () => {
  const error = new Error('not-invited');
  error.code = 'custom/not-invited';
  return error;
};

const cleanupOrphanAuthUser = async (user) => {
  try {
    if (user && typeof user.delete === 'function') {
      await user.delete();
    }
  } catch (delErr) {
    console.error('No se pudo eliminar cuenta Auth huérfana:', delErr);
  }
  try {
    await signOut(auth);
  } catch (_) {}
};

/**
 * Resuelve la identidad multi-estudio de un usuario autenticado:
 * 1) Verifica si es `platform_owner` (Custom Claim `platformOwner` o `platform_admins/{uid}`).
 * 2) Caso contrario, resuelve `estudioId` desde Custom Claim o `user_directory/{uid}`.
 */
export const resolverIdentidadUsuario = async (firestoreDb, firebaseUser) => {
  if (!firebaseUser) {
    return { isPlatformOwner: false, estudioId: null, role: null, directoryData: null };
  }

  let claims = {};
  try {
    if (typeof firebaseUser.getIdTokenResult === 'function') {
      const tokenRes = await firebaseUser.getIdTokenResult();
      claims = tokenRes?.claims || {};
    }
  } catch (claimErr) {
    console.warn('No se pudieron leer Custom Claims del token:', claimErr);
  }

  if (claims.platformOwner === true) {
    return {
      isPlatformOwner: true,
      estudioId: null,
      role: 'platform_owner',
      directoryData: null
    };
  }

  // Fallback a colección platform_admins/{uid}
  try {
    const ownerSnap = await getDoc(doc(firestoreDb, 'platform_admins', firebaseUser.uid));
    if (ownerSnap.exists() && ownerSnap.data()?.activo !== false) {
      return {
        isPlatformOwner: true,
        estudioId: null,
        role: 'platform_owner',
        directoryData: ownerSnap.data()
      };
    }
  } catch (ownerErr) {
    // Si firestore.rules bloquea o no existe, continuamos como usuario regular
    if (ownerErr?.code !== 'permission-denied') {
      console.warn('Error consultando platform_admins:', ownerErr);
    }
  }

  // Resolver tenant desde Custom Claims o user_directory/{uid}
  let estudioId = isValidEstudioId(claims.estudioId) ? claims.estudioId : null;
  let directoryData = null;

  try {
    const dirSnap = await getDoc(doc(firestoreDb, 'user_directory', firebaseUser.uid));
    if (dirSnap.exists()) {
      directoryData = dirSnap.data();
      if (!estudioId && isValidEstudioId(directoryData.estudioId)) {
        estudioId = directoryData.estudioId;
      }
    }
  } catch (dirErr) {
    if (dirErr?.code !== 'permission-denied') {
      console.warn('Error consultando user_directory:', dirErr);
    }
  }

  return {
    isPlatformOwner: false,
    estudioId,
    role: claims.rol || directoryData?.rol || null,
    directoryData
  };
};

/**
 * Carga y valida el perfil completo del usuario y su estudio en Firestore.
 * Bloquea usuarios inactivos y estudios pausados (activo === false).
 */
export const cargarPerfilEstudio = async (firestoreDb, uid, estudioId) => {
  if (!isValidEstudioId(estudioId) || !uid) {
    return { valid: false, reason: 'missing-tenant' };
  }

  try {
    const estudioSnap = await getDoc(doc(firestoreDb, 'estudios', estudioId));
    if (!estudioSnap.exists()) {
      return { valid: false, reason: 'studio-not-found' };
    }
    const estudioActual = normalizarEstudio(estudioSnap.id, estudioSnap.data());
    if (!estudioActual.activo) {
      return { valid: false, reason: 'studio-inactive', estudioActual };
    }

    const userSnap = await getDoc(doc(firestoreDb, 'estudios', estudioId, 'usuarios', uid));
    if (!userSnap.exists()) {
      return { valid: false, reason: 'user-not-found', estudioActual };
    }

    const userData = userSnap.data();
    if (userData.estado === 'inactivo') {
      return { valid: false, reason: 'user-inactive', estudioActual, userData };
    }

    return { valid: true, estudioActual, userData };
  } catch (error) {
    if (error?.code === 'permission-denied') {
      return { valid: false, reason: 'access-revoked' };
    }
    throw error;
  }
};

/**
 * Migra atómicamente un pre_registro de estudios/{estudioId}/pre_registros/{emailId}
 * hacia estudios/{estudioId}/usuarios/{uid} + user_directory/{uid}.
 */
const migrarPreRegistroDirecto = async (firestoreDb, estudioId, user, emailId, fallbackNombre) => {
  if (!isValidEstudioId(estudioId)) {
    throw new Error('ID de estudio inválido.');
  }

  const estudioRef = doc(firestoreDb, 'estudios', estudioId);
  const estudioSnap = await getDoc(estudioRef);
  if (!estudioSnap.exists() || estudioSnap.data()?.activo === false) {
    throw new Error('El estudio se encuentra temporalmente inactivo.');
  }

  const preRegistroRef = doc(firestoreDb, 'estudios', estudioId, 'pre_registros', emailId);
  const preRegistroSnap = await getDoc(preRegistroRef);

  if (!preRegistroSnap.exists()) {
    throw buildNotInvitedError();
  }

  const preData = preRegistroSnap.data();
  if (preData.estado === 'inactivo') {
    throw new Error('Esta cuenta ha sido desactivada por el administrador.');
  }

  const rolAsignado = preData.rol || 'alumno';
  const nombreFinal = preData.nombre || fallbackNombre || user.displayName || emailId.split('@')[0];

  const userDocData = {
    nombre: nombreFinal,
    email: emailId,
    telefono: preData.telefono || '',
    rol: rolAsignado,
    estado: 'activo',
    estudioId,
    fecha_registro: new Date().toISOString()
  };

  if (rolAsignado === 'alumno') {
    userDocData.plan = preData.plan || 8;
    userDocData.clases_restantes = 0;
    userDocData.turnos_fijos = preData.turnos_fijos || preData.turnosFijos || [];
  }

  const userRef = doc(firestoreDb, 'estudios', estudioId, 'usuarios', user.uid);
  const dirRef = doc(firestoreDb, 'user_directory', user.uid);

  const batch = writeBatch(firestoreDb);
  batch.set(userRef, userDocData);
  batch.set(dirRef, {
    estudioId,
    rol: rolAsignado,
    estado: 'activo',
    email: emailId
  });
  batch.delete(preRegistroRef);
  await batch.commit();

  if (rolAsignado === 'alumno') {
    await crearNotificacion(
      firestoreDb,
      estudioId,
      'admin',
      'nuevo_alumno',
      'Nuevo alumno registrado',
      `${nombreFinal} se ha registrado como alumno.`
    );
  }

  return {
    uid: user.uid,
    nombre: nombreFinal,
    email: emailId,
    role: rolAsignado,
    estudioId,
    userData: userDocData,
    estudioActual: normalizarEstudio(estudioSnap.id, estudioSnap.data())
  };
};

/**
 * Completa el registro/invitación en servidor mediante Cloud Function callable `completarRegistro`
 * sin exponer pre_registros públicamente y asignando Custom Claims `{ estudioId, rol }`.
 */
const completarRegistroViaCallable = async (user, { estudioId = null, slug = null, nombre = '' } = {}) => {
  const callable = httpsCallable(functions, 'completarRegistro');
  try {
    const response = await callable({
      estudioId: estudioId || null,
      slug: slug || null,
      nombre: nombre || user.displayName || ''
    });

    // Refrescar token para obtener inmediatamente los Custom Claims { estudioId, rol }
    if (typeof user.getIdToken === 'function') {
      await user.getIdToken(true);
    }

    const resData = response.data || {};
    return {
      uid: user.uid,
      nombre: resData.nombre || nombre || user.displayName || user.email?.split('@')[0],
      email: (resData.email || user.email || '').trim().toLowerCase(),
      role: resData.rol || 'alumno',
      estudioId: resData.estudioId
    };
  } catch (err) {
    const msg = (err?.message || '').toLowerCase();
    const code = err?.code || '';
    if (code === 'functions/not-found' || msg.includes('not-invited') || msg.includes('no invitad')) {
      throw buildNotInvitedError();
    }
    throw err;
  }
};

export const resetPassword = async (email) => {
  try {
    await sendPasswordResetEmail(auth, email);
    return true;
  } catch (error) {
    console.error('Error sending password reset email', error);
    throw error;
  }
};

export const loginWithGoogle = async (options = {}) => {
  try {
    const result = await signInWithPopup(auth, googleProvider);
    const user = result.user;
    const emailId = user.email.trim().toLowerCase();

    const identidad = await resolverIdentidadUsuario(db, user);

    if (identidad.isPlatformOwner) {
      return {
        uid: user.uid,
        nombre: user.displayName || identidad.directoryData?.nombre || emailId.split('@')[0],
        email: emailId,
        role: 'platform_owner',
        estudioId: null
      };
    }

    if (identidad.estudioId) {
      const perfil = await cargarPerfilEstudio(db, user.uid, identidad.estudioId);
      if (perfil.valid) {
        return {
          uid: user.uid,
          nombre: perfil.userData.nombre || user.displayName,
          email: emailId,
          role: perfil.userData.rol || 'alumno',
          estudioId: identidad.estudioId
        };
      }
      if (perfil.reason === 'studio-inactive') {
        await signOut(auth);
        throw new Error('El estudio se encuentra temporalmente suspendido. Comunicate con administración.');
      }
      if (perfil.reason === 'user-inactive') {
        await signOut(auth);
        throw new Error('Esta cuenta ha sido desactivada por el administrador.');
      }
    }

    // Usuario nuevo (sin entrada en user_directory): completar desde pre_registros
    try {
      if (options.estudioId && !options.useCallable) {
        const migrado = await migrarPreRegistroDirecto(db, options.estudioId, user, emailId, user.displayName);
        return {
          uid: migrado.uid,
          nombre: migrado.nombre,
          email: migrado.email,
          role: migrado.role,
          estudioId: migrado.estudioId
        };
      }
      return await completarRegistroViaCallable(user, {
        estudioId: options.estudioId || null,
        slug: options.slug || null,
        nombre: user.displayName || ''
      });
    } catch (regErr) {
      await cleanupOrphanAuthUser(user);
      throw regErr;
    }
  } catch (error) {
    console.error('Error en login con Google:', error);
    throw error;
  }
};

export const configurePersistence = async (rememberMe) => {
  try {
    await setPersistence(auth, rememberMe ? browserLocalPersistence : browserSessionPersistence);
  } catch (error) {
    console.error('Error setting persistence:', error);
  }
};

export const loginWithEmail = async (email, password, rememberMe, options = {}) => {
  try {
    await configurePersistence(rememberMe);
    const emailId = email.trim().toLowerCase();
    const result = await signInWithEmailAndPassword(auth, emailId, password);
    const user = result.user;

    const identidad = await resolverIdentidadUsuario(db, user);

    if (identidad.isPlatformOwner) {
      return {
        uid: user.uid,
        nombre: user.displayName || identidad.directoryData?.nombre || emailId.split('@')[0],
        email: emailId,
        role: 'platform_owner',
        estudioId: null
      };
    }

    if (identidad.estudioId) {
      const perfil = await cargarPerfilEstudio(db, user.uid, identidad.estudioId);
      if (perfil.valid) {
        return {
          uid: user.uid,
          nombre: user.displayName || perfil.userData.nombre || emailId.split('@')[0],
          email: user.email || emailId,
          role: perfil.userData.rol || 'alumno',
          estudioId: identidad.estudioId
        };
      }
      if (perfil.reason === 'studio-inactive') {
        await signOut(auth);
        throw new Error('El estudio se encuentra temporalmente suspendido. Comunicate con administración.');
      }
      if (perfil.reason === 'user-inactive') {
        await signOut(auth);
        throw new Error('Esta cuenta ha sido desactivada por el administrador.');
      }
      if (perfil.reason === 'access-revoked') {
        await signOut(auth);
        throw new Error('Tu cuenta ha sido desactivada o el estudio se encuentra temporalmente suspendido. Comunicate con administración.');
      }
    }

    // Auto-reparación: si pudo autenticarse pero no tiene perfil en Firestore, intentar migrar pre_registro
    try {
      if (options.estudioId && !options.useCallable) {
        const migrado = await migrarPreRegistroDirecto(db, options.estudioId, user, emailId, user.displayName);
        return {
          uid: migrado.uid,
          nombre: migrado.nombre,
          email: migrado.email,
          role: migrado.role,
          estudioId: migrado.estudioId
        };
      }
      return await completarRegistroViaCallable(user, {
        estudioId: options.estudioId || null,
        slug: options.slug || null,
        nombre: user.displayName || ''
      });
    } catch (repairErr) {
      await signOut(auth);
      if (repairErr?.code === 'custom/not-invited') {
        throw new Error('Tu cuenta no tiene datos asociados en el sistema. Comunícate con un profesor.');
      }
      throw repairErr;
    }
  } catch (error) {
    if (error?.code === 'permission-denied') {
      try {
        await signOut(auth);
      } catch {
        // Ignorar error secundario al cerrar sesión
      }
    }
    console.error('Error en login con Email:', error);
    throw error;
  }
};

export const registerWithEmail = async (email, password, nombre, options = {}) => {
  try {
    const emailId = email.trim().toLowerCase();

    // Camino directo cuando se especifica estudioId explícito (por ejemplo entornos de prueba o flujo directo con estudioId)
    if (options.estudioId && !options.useCallable) {
      const estudioId = options.estudioId;
      const preRegistroRef = doc(db, 'estudios', estudioId, 'pre_registros', emailId);

      let preRegistroSnap = null;
      let user = null;

      try {
        preRegistroSnap = await getDoc(preRegistroRef);
      } catch (preErr) {
        if (preErr?.code !== 'permission-denied') {
          throw preErr;
        }
      }

      if (preRegistroSnap) {
        if (!preRegistroSnap.exists()) {
          throw buildNotInvitedError();
        }
        if (preRegistroSnap.data().estado === 'inactivo') {
          throw new Error('Esta cuenta ha sido desactivada por el administrador.');
        }
        const result = await createUserWithEmailAndPassword(auth, emailId, password);
        user = result.user;
      } else {
        const result = await createUserWithEmailAndPassword(auth, emailId, password);
        user = result.user;
      }

      let migrado;
      try {
        migrado = await migrarPreRegistroDirecto(db, estudioId, user, emailId, nombre);
      } catch (migErr) {
        await cleanupOrphanAuthUser(user);
        throw migErr;
      }

      try {
        await updateProfile(user, { displayName: migrado.nombre });
      } catch (e) {
        console.error('Error silencioso al actualizar displayName:', e);
      }

      return {
        uid: migrado.uid,
        nombre: migrado.nombre,
        email: migrado.email,
        role: migrado.role,
        estudioId: migrado.estudioId
      };
    }

    // Flujo multi-estudio seguro vía Cloud Function callable `completarRegistro` (cero exposición de PII)
    const result = await createUserWithEmailAndPassword(auth, emailId, password);
    const user = result.user;

    let registrado;
    try {
      registrado = await completarRegistroViaCallable(user, {
        estudioId: options.estudioId || null,
        slug: options.slug || null,
        nombre
      });
    } catch (callErr) {
      await cleanupOrphanAuthUser(user);
      throw callErr;
    }

    try {
      await updateProfile(user, { displayName: registrado.nombre || nombre });
    } catch (e) {
      console.error('Error silencioso al actualizar displayName:', e);
    }

    return registrado;
  } catch (error) {
    console.error('Error en registro con Email:', error);
    throw error;
  }
};

export const logout = async () => {
  try {
    await signOut(auth);
  } catch (error) {
    console.error('Error cerrar sesión:', error);
    throw error;
  }
};

/**
 * Archiva (Soft Delete) a un usuario o pre-registro dentro de un estudio.
 */
export const archivarUsuario = async (dbInstance, estudioId, uid, isPreRegistro = false) => {
  if (!isValidEstudioId(estudioId) || !uid) {
    return { success: false, error: 'ID de estudio o usuario inválido.' };
  }
  const colName = isPreRegistro ? 'pre_registros' : 'usuarios';
  const ref = doc(dbInstance, 'estudios', estudioId, colName, uid);
  try {
    await updateDoc(ref, { estado: 'inactivo' });
    return { success: true };
  } catch (error) {
    console.error('Error archivando usuario:', error);
    return { success: false, error: error.message };
  }
};

/**
 * Reactiva a un usuario archivado dentro de un estudio.
 */
export const reactivarUsuario = async (dbInstance, estudioId, uid, isPreRegistro = false) => {
  if (!isValidEstudioId(estudioId) || !uid) {
    return { success: false, error: 'ID de estudio o usuario inválido.' };
  }
  const colName = isPreRegistro ? 'pre_registros' : 'usuarios';
  const ref = doc(dbInstance, 'estudios', estudioId, colName, uid);
  try {
    await updateDoc(ref, { estado: 'activo' });
    return { success: true };
  } catch (error) {
    console.error('Error reactivando usuario:', error);
    return { success: false, error: error.message };
  }
};

/**
 * Actualiza datos básicos (nombre y teléfono) de un usuario o pre-registro dentro del estudio.
 */
export const actualizarDatosUsuario = async (dbInstance, estudioId, uid, datos, isPreRegistro = false) => {
  if (!isValidEstudioId(estudioId) || !uid) {
    return { success: false, error: 'ID de estudio o usuario inválido.' };
  }
  const nombreLimpio = String(datos?.nombre || '').trim();
  const telefonoLimpio = String(datos?.telefono || '').trim();

  if (nombreLimpio.length < 2) {
    return { success: false, error: 'El nombre debe tener al menos 2 caracteres.' };
  }

  const colName = isPreRegistro ? 'pre_registros' : 'usuarios';
  const ref = doc(dbInstance, 'estudios', estudioId, colName, uid);
  try {
    await updateDoc(ref, {
      nombre: nombreLimpio,
      telefono: telefonoLimpio
    });
    return { success: true };
  } catch (error) {
    console.error('Error actualizando datos de usuario:', error);
    return { success: false, error: error.message };
  }
};

/**
 * Elimina definitivamente un pre-registro (invitación pendiente antes de que el usuario cree su cuenta).
 * Libera inmediatamente el email y los horarios fijos ocupados.
 */
export const eliminarPreRegistro = async (dbInstance, estudioId, emailId) => {
  if (!isValidEstudioId(estudioId) || !emailId) {
    return { success: false, error: 'ID de estudio o pre-registro inválido.' };
  }
  const ref = doc(dbInstance, 'estudios', estudioId, 'pre_registros', emailId);
  try {
    await deleteDoc(ref);
    return { success: true };
  } catch (error) {
    console.error('Error eliminando pre-registro:', error);
    return { success: false, error: error.message };
  }
};
