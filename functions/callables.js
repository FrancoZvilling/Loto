const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { getFirestore } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
const { isValidWasenderUrl } = require('./wasender');

const ALLOWED_PRICE_KEYS = ['plan_4_clases', 'plan_8_clases', 'plan_12_clases'];
const ALLOWED_DAYS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

const DEFAULT_HORARIOS_POR_DIA = {
  'Lunes':     ['08:00', '09:00', '10:00', '11:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00'],
  'Martes':    ['08:00', '09:00', '10:00', '11:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00'],
  'Miércoles': ['08:00', '09:00', '10:00', '11:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00'],
  'Jueves':    ['08:00', '09:00', '10:00', '11:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00'],
  'Viernes':   ['08:00', '09:00', '10:00', '11:00', '15:00', '18:00', '19:00', '20:00']
};

const DEFAULT_PRECIOS = {
  plan_4_clases: 8000,
  plan_8_clases: 15000,
  plan_12_clases: 20000
};

const isValidEstudioId = (id) =>
  typeof id === 'string' && id.trim().length >= 2 && !id.includes('/');

const normalizeSlug = (raw) => {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
};

const isValidHora = (hora) => {
  if (typeof hora !== 'string' || !/^\d{2}:\d{2}$/.test(hora)) return false;
  const [h, m] = hora.split(':').map(Number);
  return h >= 0 && h <= 23 && m >= 0 && m <= 59;
};

const validarPrecios = (rawPrecios) => {
  const input = rawPrecios || DEFAULT_PRECIOS;
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpsError('invalid-argument', 'Formato de precios inválido.');
  }
  const result = {};
  for (const key of ALLOWED_PRICE_KEYS) {
    const val = Number(input[key]);
    if (!Number.isFinite(val) || val <= 0) {
      throw new HttpsError('invalid-argument', `El precio para ${key} debe ser un número mayor a 0.`);
    }
    result[key] = val;
  }
  return result;
};

const validarHorariosPorDia = (rawHorarios) => {
  const input = rawHorarios || DEFAULT_HORARIOS_POR_DIA;
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpsError('invalid-argument', 'Formato de horarios por día inválido.');
  }
  const normalizados = {};
  for (const [dia, horas] of Object.entries(input)) {
    if (!ALLOWED_DAYS.includes(dia)) {
      throw new HttpsError('invalid-argument', `Día no permitido en horarios: ${dia}`);
    }
    if (!Array.isArray(horas)) {
      throw new HttpsError('invalid-argument', `Los horarios de ${dia} deben ser una lista.`);
    }
    const limpias = Array.from(new Set(horas.map((h) => String(h).trim()).filter(Boolean)));
    for (const h of limpias) {
      if (!isValidHora(h)) {
        throw new HttpsError('invalid-argument', `Horario inválido (${h}) en ${dia}.`);
      }
    }
    limpias.sort((a, b) => a.localeCompare(b));
    normalizados[dia] = limpias;
  }
  return normalizados;
};

async function isCallerPlatformOwner(db, authContext) {
  if (!authContext || !authContext.uid) return false;
  if (authContext.token && authContext.token.platformOwner === true) {
    return true;
  }
  const ownerSnap = await db.collection('platform_admins').doc(authContext.uid).get();
  return ownerSnap.exists && ownerSnap.data()?.activo !== false;
}

async function assertPlatformOwner(db, authContext) {
  if (!authContext) {
    throw new HttpsError('unauthenticated', 'Debés iniciar sesión.');
  }
  const ok = await isCallerPlatformOwner(db, authContext);
  if (!ok) {
    throw new HttpsError('permission-denied', 'Acción reservada exclusivamente al dueño de la plataforma.');
  }
}

const CALLABLE_OPTS = {
  invoker: 'public',
  cors: true
};

/**
 * Crea un nuevo estudio y el pre-registro de su primer superadmin (solo platform_owner).
 */
exports.crearEstudio = onCall(CALLABLE_OPTS, async (request) => {
  const db = getFirestore();
  await assertPlatformOwner(db, request.auth);

  const data = request.data || {};
  const nombre = typeof data.nombre === 'string' ? data.nombre.trim() : '';
  const slug = normalizeSlug(data.slug || nombre);
  const maxCamillas = data.max_camillas !== undefined ? Number(data.max_camillas) : 8;
  const superadminEmail = typeof data.superadminEmail === 'string'
    ? data.superadminEmail.trim().toLowerCase()
    : '';
  const superadminNombre = typeof data.superadminNombre === 'string'
    ? data.superadminNombre.trim()
    : '';
  const superadminTelefono = typeof data.superadminTelefono === 'string'
    ? data.superadminTelefono.trim()
    : '';

  if (!nombre || nombre.length < 2) {
    throw new HttpsError('invalid-argument', 'El nombre del estudio es obligatorio.');
  }
  if (!slug || slug.length < 2) {
    throw new HttpsError('invalid-argument', 'El slug del estudio es inválido.');
  }
  if (!Number.isInteger(maxCamillas) || maxCamillas < 1 || maxCamillas > 50) {
    throw new HttpsError('invalid-argument', 'max_camillas debe ser un entero entre 1 y 50.');
  }
  if (!superadminEmail || !superadminEmail.includes('@')) {
    throw new HttpsError('invalid-argument', 'El email del superadmin inicial es inválido.');
  }
  if (!superadminNombre) {
    throw new HttpsError('invalid-argument', 'El nombre del superadmin inicial es obligatorio.');
  }

  const precios = validarPrecios(data.precios);
  const horariosPorDia = validarHorariosPorDia(data.horarios_por_dia);
  const estudioId = slug;

  const estudioRef = db.collection('estudios').doc(estudioId);
  const preRegRef = estudioRef.collection('pre_registros').doc(superadminEmail);

  await db.runTransaction(async (tx) => {
    const existing = await tx.get(estudioRef);
    if (existing.exists) {
      throw new HttpsError('already-exists', `Ya existe un estudio con el slug "${slug}".`);
    }

    const ahoraIso = new Date().toISOString();
    tx.set(estudioRef, {
      nombre,
      slug,
      activo: true,
      alias_bancario: typeof data.alias_bancario === 'string' ? data.alias_bancario.trim() : '',
      datos_pago_extra: data.datos_pago_extra || { banco: '', titular: '', cbu: '' },
      max_camillas: maxCamillas,
      horarios_por_dia: horariosPorDia,
      precios,
      whatsapp_habilitado: false,
      creadoEn: ahoraIso
    });

    tx.set(preRegRef, {
      nombre: superadminNombre,
      email: superadminEmail,
      telefono: superadminTelefono,
      rol: 'superadmin',
      estado: 'activo',
      fecha_registro: ahoraIso
    });
  });

  return { success: true, estudioId, slug };
});

/**
 * Activa o pausa un estudio existente (solo platform_owner).
 */
exports.actualizarEstadoEstudio = onCall(CALLABLE_OPTS, async (request) => {
  const db = getFirestore();
  await assertPlatformOwner(db, request.auth);

  const { estudioId, activo } = request.data || {};
  if (!isValidEstudioId(estudioId)) {
    throw new HttpsError('invalid-argument', 'estudioId inválido.');
  }
  if (typeof activo !== 'boolean') {
    throw new HttpsError('invalid-argument', 'El campo activo debe ser booleano.');
  }

  const estudioRef = db.collection('estudios').doc(estudioId);
  const snap = await estudioRef.get();
  if (!snap.exists) {
    throw new HttpsError('not-found', 'Estudio no encontrado.');
  }

  await estudioRef.update({ activo });
  return { success: true, estudioId, activo };
});

/**
 * Valida la invitación del usuario autenticado (o consulta branding público mínimo por slug sin exponer PII).
 */
exports.validarInvitacion = onCall(CALLABLE_OPTS, async (request) => {
  const db = getFirestore();
  const data = request.data || {};
  const rawSlug = typeof data.slug === 'string' ? normalizeSlug(data.slug) : '';
  const rawEstudioId = isValidEstudioId(data.estudioId) ? data.estudioId.trim() : '';

  let estudioDoc = null;
  if (rawEstudioId) {
    const snap = await db.collection('estudios').doc(rawEstudioId).get();
    if (snap.exists) estudioDoc = snap;
  } else if (rawSlug) {
    const byId = await db.collection('estudios').doc(rawSlug).get();
    if (byId.exists) {
      estudioDoc = byId;
    } else {
      const qSnap = await db.collection('estudios').where('slug', '==', rawSlug).limit(1).get();
      if (!qSnap.empty) estudioDoc = qSnap.docs[0];
    }
  }

  // Si no hay usuario autenticado, solo devolver branding público mínimo del estudio (CERO PII de pre_registros)
  if (!request.auth) {
    if (!estudioDoc) {
      return { exists: false };
    }
    const eData = estudioDoc.data();
    return {
      exists: true,
      estudioId: estudioDoc.id,
      nombre: eData.nombre,
      slug: eData.slug || estudioDoc.id,
      activo: eData.activo === true
    };
  }

  const emailId = (request.auth.token?.email || '').trim().toLowerCase();
  if (!emailId) {
    throw new HttpsError('invalid-argument', 'La cuenta autenticada no tiene correo verificado.');
  }

  if (estudioDoc) {
    const eData = estudioDoc.data();
    if (eData.activo !== true) {
      return { invited: false, reason: 'studio-inactive', estudioId: estudioDoc.id };
    }
    const preSnap = await estudioDoc.ref.collection('pre_registros').doc(emailId).get();
    if (!preSnap.exists) {
      return { invited: false, reason: 'not-invited', estudioId: estudioDoc.id };
    }
    const preData = preSnap.data();
    if (preData.estado === 'inactivo') {
      return { invited: false, reason: 'inactive', estudioId: estudioDoc.id };
    }
    return {
      invited: true,
      estudioId: estudioDoc.id,
      estudioNombre: eData.nombre,
      rol: preData.rol || 'alumno'
    };
  }

  // Sin slug/estudioId: buscar en estudios activos para el email autenticado
  const estudiosSnap = await db.collection('estudios').where('activo', '==', true).get();
  for (const docSnap of estudiosSnap.docs) {
    const preSnap = await docSnap.ref.collection('pre_registros').doc(emailId).get();
    if (preSnap.exists && preSnap.data()?.estado !== 'inactivo') {
      return {
        invited: true,
        estudioId: docSnap.id,
        estudioNombre: docSnap.data().nombre,
        rol: preSnap.data().rol || 'alumno'
      };
    }
  }

  return { invited: false, reason: 'not-invited' };
});

/**
 * Completa el registro de un usuario autenticado validando su pre_registro en servidor,
 * creando atómicamente estudios/{estudioId}/usuarios/{uid} + user_directory/{uid},
 * borrando pre_registros/{email} y asignando Custom Claims { estudioId, rol }.
 */
exports.completarRegistro = onCall(CALLABLE_OPTS, async (request) => {
  if (!request.auth || !request.auth.uid) {
    throw new HttpsError('unauthenticated', 'Debés iniciar sesión para completar el registro.');
  }

  const emailId = (request.auth.token?.email || '').trim().toLowerCase();
  if (!emailId) {
    throw new HttpsError('invalid-argument', 'La cuenta no posee un correo electrónico válido.');
  }

  const uid = request.auth.uid;
  const payload = request.data || {};
  const fallbackNombre = typeof payload.nombre === 'string' ? payload.nombre.trim() : '';
  const requestedEstudioId = isValidEstudioId(payload.estudioId) ? payload.estudioId.trim() : null;
  const requestedSlug = typeof payload.slug === 'string' && payload.slug.trim()
    ? normalizeSlug(payload.slug)
    : null;

  const db = getFirestore();
  const auth = getAuth();

  // 1. Si ya está registrado en user_directory/{uid}, validar estado y asegurar Custom Claims
  const existingDirSnap = await db.collection('user_directory').doc(uid).get();
  if (existingDirSnap.exists) {
    const dir = existingDirSnap.data();
    const estudioSnap = await db.collection('estudios').doc(dir.estudioId).get();
    if (!estudioSnap.exists || estudioSnap.data()?.activo !== true) {
      throw new HttpsError('failed-precondition', 'El estudio se encuentra temporalmente suspendido.');
    }
    const userSnap = await estudioSnap.ref.collection('usuarios').doc(uid).get();
    if (!userSnap.exists) {
      throw new HttpsError('not-found', 'not-invited');
    }
    const userData = userSnap.data();
    if (userData.estado === 'inactivo') {
      throw new HttpsError('permission-denied', 'Esta cuenta ha sido desactivada por el administrador.');
    }
    const rol = userData.rol || dir.rol || 'alumno';
    await auth.setCustomUserClaims(uid, { estudioId: dir.estudioId, rol });
    return {
      success: true,
      estudioId: dir.estudioId,
      rol,
      nombre: userData.nombre || fallbackNombre || emailId.split('@')[0],
      email: emailId
    };
  }

  // 2. Localizar el estudio donde existe el pre_registro para emailId
  let targetEstudioDoc = null;
  let preRegFound = false;

  if (requestedEstudioId || requestedSlug) {
    if (requestedEstudioId) {
      const snap = await db.collection('estudios').doc(requestedEstudioId).get();
      if (snap.exists) targetEstudioDoc = snap;
    } else if (requestedSlug) {
      const byId = await db.collection('estudios').doc(requestedSlug).get();
      if (byId.exists) {
        targetEstudioDoc = byId;
      } else {
        const qSnap = await db.collection('estudios').where('slug', '==', requestedSlug).limit(1).get();
        if (!qSnap.empty) targetEstudioDoc = qSnap.docs[0];
      }
    }

    if (!targetEstudioDoc) {
      throw new HttpsError('not-found', 'not-invited');
    }
    if (targetEstudioDoc.data()?.activo !== true) {
      throw new HttpsError('failed-precondition', 'El estudio se encuentra temporalmente suspendido.');
    }
    const preSnap = await targetEstudioDoc.ref.collection('pre_registros').doc(emailId).get();
    if (preSnap.exists) preRegFound = true;
  } else {
    const estudiosSnap = await db.collection('estudios').where('activo', '==', true).get();
    for (const estDoc of estudiosSnap.docs) {
      const preSnap = await estDoc.ref.collection('pre_registros').doc(emailId).get();
      if (preSnap.exists) {
        targetEstudioDoc = estDoc;
        preRegFound = true;
        break;
      }
    }
  }

  if (!targetEstudioDoc || !preRegFound) {
    throw new HttpsError('not-found', 'not-invited');
  }

  const estudioId = targetEstudioDoc.id;
  const estudioRef = targetEstudioDoc.ref;
  const preRegistroRef = estudioRef.collection('pre_registros').doc(emailId);
  const userRef = estudioRef.collection('usuarios').doc(uid);
  const dirRef = db.collection('user_directory').doc(uid);

  // 3. Migración atómica en transacción
  const migrated = await db.runTransaction(async (tx) => {
    const estSnap = await tx.get(estudioRef);
    if (!estSnap.exists || estSnap.data()?.activo !== true) {
      throw new HttpsError('failed-precondition', 'El estudio se encuentra temporalmente suspendido.');
    }

    const preSnap = await tx.get(preRegistroRef);
    if (!preSnap.exists) {
      throw new HttpsError('not-found', 'not-invited');
    }

    const preData = preSnap.data();
    if (preData.estado === 'inactivo') {
      throw new HttpsError('permission-denied', 'Esta cuenta ha sido desactivada por el administrador.');
    }

    const rolAsignado = preData.rol || 'alumno';
    const nombreFinal = preData.nombre || fallbackNombre || request.auth.token?.name || emailId.split('@')[0];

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

    tx.set(userRef, userDocData);
    tx.set(dirRef, {
      estudioId,
      rol: rolAsignado,
      estado: 'activo',
      email: emailId
    });
    tx.delete(preRegistroRef);

    let notifRef = null;
    if (rolAsignado === 'alumno') {
      notifRef = estudioRef.collection('notificaciones').doc();
      tx.set(notifRef, {
        usuarioId: 'admin',
        tipo: 'nuevo_alumno',
        titulo: 'Nuevo alumno registrado',
        mensaje: `${nombreFinal} se ha registrado como alumno.`,
        leida: false,
        fecha: new Date().toISOString()
      });
    }

    return {
      rol: rolAsignado,
      nombre: nombreFinal,
      preDataSnapshot: { ...preData },
      notifRef
    };
  });

  // 4. Asignar Custom Claims { estudioId, rol } con compensación atómica si falla Auth IAM
  try {
    await auth.setCustomUserClaims(uid, {
      estudioId,
      rol: migrated.rol
    });
  } catch (claimsErr) {
    console.error(`[completarRegistro] Error asignando Custom Claims para uid=${uid}. Revirtiendo Firestore...`, claimsErr);
    try {
      const rollbackBatch = db.batch();
      rollbackBatch.delete(userRef);
      rollbackBatch.delete(dirRef);
      rollbackBatch.set(preRegistroRef, migrated.preDataSnapshot);
      if (migrated.notifRef) {
        rollbackBatch.delete(migrated.notifRef);
      }
      await rollbackBatch.commit();
    } catch (rollbackErr) {
      console.error(`[completarRegistro] Error revirtiendo Firestore para uid=${uid}:`, rollbackErr);
    }
    throw claimsErr;
  }

  return {
    success: true,
    estudioId,
    rol: migrated.rol,
    nombre: migrated.nombre,
    email: emailId
  };
});

/**
 * Guarda credenciales privadas de integraciones (ej. WasenderAPI) en
 * estudios/{estudioId}/secretos/integraciones (inaccesible desde clientes).
 * Solo permitido a platform_owner o superadmin activo de ese mismo estudio.
 */
exports.guardarSecretosEstudio = onCall(CALLABLE_OPTS, async (request) => {
  if (!request.auth || !request.auth.uid) {
    throw new HttpsError('unauthenticated', 'Debés iniciar sesión.');
  }

  const db = getFirestore();
  const data = request.data || {};
  const estudioId = isValidEstudioId(data.estudioId) ? data.estudioId.trim() : null;
  if (!estudioId) {
    throw new HttpsError('invalid-argument', 'estudioId inválido.');
  }

  const estudioRef = db.collection('estudios').doc(estudioId);
  const estudioSnap = await estudioRef.get();
  const isOwner = await isCallerPlatformOwner(db, request.auth);

  if (!isOwner) {
    if (!estudioSnap.exists || estudioSnap.data()?.activo !== true) {
      throw new HttpsError('permission-denied', 'El estudio no está activo.');
    }
    const userSnap = await estudioRef
      .collection('usuarios')
      .doc(request.auth.uid)
      .get();

    if (
      !userSnap.exists ||
      userSnap.data()?.estado === 'inactivo' ||
      userSnap.data()?.rol !== 'superadmin'
    ) {
      throw new HttpsError('permission-denied', 'Solo el superadmin del estudio o el dueño de la plataforma puede configurar integraciones.');
    }
  } else if (!estudioSnap.exists) {
    throw new HttpsError('not-found', 'Estudio no encontrado.');
  }

  const secretPayload = {
    updatedAt: new Date().toISOString(),
    updatedBy: request.auth.uid
  };

  if (typeof data.wasender_api_key === 'string') {
    secretPayload.wasender_api_key = data.wasender_api_key.trim();
  }
  if (data.wasender_api_url !== undefined) {
    if (typeof data.wasender_api_url !== 'string') {
      throw new HttpsError('invalid-argument', 'wasender_api_url debe ser una URL válida.');
    }
    const urlLimpia = data.wasender_api_url.trim();
    if (urlLimpia) {
      if (!isValidWasenderUrl(urlLimpia)) {
        throw new HttpsError(
          'invalid-argument',
          'URL de WasenderAPI inválida: debe usar https:// y pertenecer al dominio oficial wasenderapi.com.'
        );
      }
      secretPayload.wasender_api_url = urlLimpia;
    }
  }

  const batch = db.batch();
  batch.set(estudioRef.collection('secretos').doc('integraciones'), secretPayload, { merge: true });

  if (typeof data.whatsapp_habilitado === 'boolean') {
    batch.update(estudioRef, { whatsapp_habilitado: data.whatsapp_habilitado });
  }

  await batch.commit();
  return { success: true };
});
