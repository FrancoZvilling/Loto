import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { functions } from '../config/firebase';
import { HORARIOS_POR_DIA } from '../utils/calendarUtils';

export const ALLOWED_PRICE_KEYS = ['plan_4_clases', 'plan_8_clases', 'plan_12_clases'];
export const ALLOWED_DAYS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

export const DEFAULT_PRECIOS = {
  plan_4_clases: 8000,
  plan_8_clases: 15000,
  plan_12_clases: 20000
};

export const DEFAULT_MAX_CAMILLAS = 8;

export const isValidEstudioId = (estudioId) =>
  typeof estudioId === 'string' && estudioId.trim().length > 0 && !estudioId.includes('/');

export const normalizeSlug = (rawSlug) => {
  if (typeof rawSlug !== 'string') return '';
  return rawSlug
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

/**
 * Normaliza los datos de un estudio aplicando defaults seguros para la UI y servicios.
 */
export const normalizarEstudio = (id, data = {}) => ({
  id,
  nombre: data.nombre || 'Estudio de Pilates',
  slug: data.slug || id,
  activo: data.activo !== false,
  alias_bancario: data.alias_bancario || '',
  datos_pago_extra: data.datos_pago_extra || { banco: '', titular: '', cbu: '' },
  max_camillas: Number.isInteger(data.max_camillas) && data.max_camillas > 0 ? data.max_camillas : DEFAULT_MAX_CAMILLAS,
  horarios_por_dia: data.horarios_por_dia && typeof data.horarios_por_dia === 'object'
    ? data.horarios_por_dia
    : HORARIOS_POR_DIA,
  precios: {
    ...DEFAULT_PRECIOS,
    ...(data.precios && typeof data.precios === 'object' ? data.precios : {})
  },
  whatsapp_habilitado: Boolean(data.whatsapp_habilitado),
  creadoEn: data.creadoEn || null
});

/**
 * Valida un objeto de precios de planes (esquema estricto y montos positivos).
 */
export const validarPrecios = (nuevosPrecios) => {
  if (!nuevosPrecios || typeof nuevosPrecios !== 'object' || Array.isArray(nuevosPrecios)) {
    return { valid: false, error: 'Formato de precios inválido.' };
  }
  const entries = Object.entries(nuevosPrecios);
  if (entries.length === 0) {
    return { valid: false, error: 'No se recibieron precios para actualizar.' };
  }
  const preciosValidados = {};
  for (const [key, value] of entries) {
    if (!ALLOWED_PRICE_KEYS.includes(key)) {
      return { valid: false, error: `Campo de precio no permitido: ${key}` };
    }
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      return { valid: false, error: `El precio para ${key} debe ser un número positivo válido.` };
    }
    preciosValidados[key] = value;
  }
  return { valid: true, precios: preciosValidados };
};

/**
 * Valida la grilla de horarios por día del estudio.
 */
export const validarHorariosPorDia = (horariosPorDia) => {
  if (!horariosPorDia || typeof horariosPorDia !== 'object' || Array.isArray(horariosPorDia)) {
    return { valid: false, error: 'Formato de horarios por día inválido.' };
  }
  const normalizados = {};
  for (const [dia, horas] of Object.entries(horariosPorDia)) {
    if (!ALLOWED_DAYS.includes(dia)) {
      return { valid: false, error: `Día no permitido en la grilla: ${dia}` };
    }
    if (!Array.isArray(horas)) {
      return { valid: false, error: `Los horarios para ${dia} deben ser una lista.` };
    }
    const horasLimpias = Array.from(new Set(horas.map((h) => String(h).trim()).filter(Boolean)));
    for (const h of horasLimpias) {
      if (!isValidHora(h)) {
        return { valid: false, error: `Horario inválido (${h}) en el día ${dia}. Debe ser HH:MM.` };
      }
    }
    horasLimpias.sort((a, b) => a.localeCompare(b));
    normalizados[dia] = horasLimpias;
  }
  return { valid: true, horarios_por_dia: normalizados };
};

/**
 * Obtiene un estudio por su ID.
 */
export const obtenerEstudio = async (db, estudioId) => {
  if (!isValidEstudioId(estudioId)) return null;
  const ref = doc(db, 'estudios', estudioId);
  const snap = await getDoc(ref);
  if (!snap.exists()) return null;
  return normalizarEstudio(snap.id, snap.data());
};

/**
 * Se suscribe en tiempo real a los cambios de configuración de un estudio.
 */
export const suscribirEstudio = (db, estudioId, onData, onError) => {
  if (!isValidEstudioId(estudioId)) {
    return () => {};
  }
  const ref = doc(db, 'estudios', estudioId);
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onData(null);
      } else {
        onData(normalizarEstudio(snap.id, snap.data()));
      }
    },
    (error) => {
      console.error(`Error suscribiendo estudio ${estudioId}:`, error);
      if (onError) onError(error);
    }
  );
};

/**
 * Actualiza los precios de un estudio dentro de estudios/{estudioId}.precios.
 */
export const actualizarPreciosEstudio = async (db, estudioId, nuevosPrecios) => {
  if (!isValidEstudioId(estudioId)) {
    return { success: false, error: 'ID de estudio inválido.' };
  }
  const check = validarPrecios(nuevosPrecios);
  if (!check.valid) {
    return { success: false, error: check.error };
  }

  try {
    const estudioRef = doc(db, 'estudios', estudioId);
    await setDoc(estudioRef, { precios: check.precios }, { merge: true });
    return { success: true };
  } catch (error) {
    console.error('Error al actualizar precios del estudio:', error);
    return { success: false, error: error.message };
  }
};

/**
 * Actualiza la configuración editable de un estudio (usado por superadmin del estudio).
 * No permite modificar `activo` ni `slug` (reservados a platform_owner).
 */
export const actualizarConfigEstudio = async (db, estudioId, cambios) => {
  if (!isValidEstudioId(estudioId)) {
    return { success: false, error: 'ID de estudio inválido.' };
  }
  if (!cambios || typeof cambios !== 'object' || Array.isArray(cambios)) {
    return { success: false, error: 'Datos de configuración inválidos.' };
  }

  const updatePayload = {};

  if ('nombre' in cambios) {
    const nombre = typeof cambios.nombre === 'string' ? cambios.nombre.trim() : '';
    if (!nombre || nombre.length < 2) {
      return { success: false, error: 'El nombre del estudio debe tener al menos 2 caracteres.' };
    }
    updatePayload.nombre = nombre;
  }

  if ('alias_bancario' in cambios) {
    if (typeof cambios.alias_bancario !== 'string') {
      return { success: false, error: 'Alias bancario inválido.' };
    }
    updatePayload.alias_bancario = cambios.alias_bancario.trim();
  }

  if ('datos_pago_extra' in cambios) {
    const extra = cambios.datos_pago_extra;
    if (typeof extra === 'string') {
      updatePayload.datos_pago_extra = extra.trim();
    } else if (extra && typeof extra === 'object' && !Array.isArray(extra)) {
      updatePayload.datos_pago_extra = {
        banco: typeof extra.banco === 'string' ? extra.banco.trim() : '',
        titular: typeof extra.titular === 'string' ? extra.titular.trim() : '',
        cbu: typeof extra.cbu === 'string' ? extra.cbu.trim() : ''
      };
    } else {
      return { success: false, error: 'Formato de datos de pago extra inválido.' };
    }
  }

  if ('max_camillas' in cambios) {
    const maxCamillas = Number(cambios.max_camillas);
    if (!Number.isInteger(maxCamillas) || maxCamillas < 1 || maxCamillas > 50) {
      return { success: false, error: 'La cantidad de camillas debe ser un entero entre 1 y 50.' };
    }
    updatePayload.max_camillas = maxCamillas;
  }

  if ('horarios_por_dia' in cambios) {
    const checkHorarios = validarHorariosPorDia(cambios.horarios_por_dia);
    if (!checkHorarios.valid) {
      return { success: false, error: checkHorarios.error };
    }
    updatePayload.horarios_por_dia = checkHorarios.horarios_por_dia;
  }

  if ('precios' in cambios) {
    const checkPrecios = validarPrecios(cambios.precios);
    if (!checkPrecios.valid) {
      return { success: false, error: checkPrecios.error };
    }
    updatePayload.precios = checkPrecios.precios;
  }

  if ('whatsapp_habilitado' in cambios) {
    updatePayload.whatsapp_habilitado = Boolean(cambios.whatsapp_habilitado);
  }

  if (Object.keys(updatePayload).length === 0) {
    return { success: false, error: 'No se especificaron campos válidos para actualizar.' };
  }

  try {
    const estudioRef = doc(db, 'estudios', estudioId);
    if (updatePayload.precios) {
      const estudioSnap = await getDoc(estudioRef);
      const preciosExistentes = estudioSnap.exists() ? (estudioSnap.data()?.precios || {}) : {};
      updatePayload.precios = {
        ...preciosExistentes,
        ...updatePayload.precios
      };
    }
    await updateDoc(estudioRef, updatePayload);
    return { success: true };
  } catch (error) {
    console.error('Error al actualizar configuración del estudio:', error);
    return { success: false, error: error.message };
  }
};

// ============================================================================
// GESTIÓN DE ESTUDIOS (EXCLUSIVO platform_owner)
// ============================================================================

/**
 * Lista todos los estudios registrados en la plataforma (solo platform_owner).
 */
export const listarEstudios = async (db) => {
  const snap = await getDocs(collection(db, 'estudios'));
  const estudios = snap.docs.map((d) => normalizarEstudio(d.id, d.data()));
  estudios.sort((a, b) => (a.nombre || '').localeCompare(b.nombre || ''));
  return estudios;
};

/**
 * Suscripción en tiempo real a todos los estudios (panel platform_owner).
 */
export const suscribirEstudios = (db, onData, onError) => {
  return onSnapshot(
    collection(db, 'estudios'),
    (snap) => {
      const estudios = snap.docs.map((d) => normalizarEstudio(d.id, d.data()));
      estudios.sort((a, b) => (a.nombre || '').localeCompare(b.nombre || ''));
      onData(estudios);
    },
    (error) => {
      console.error('Error suscribiendo estudios:', error);
      if (onError) onError(error);
    }
  );
};

/**
 * Crea un nuevo estudio y el pre-registro de su primer superadmin.
 * Si options.useCallable === true, invoca la Cloud Function callable `crearEstudio`.
 * De lo contrario opera atómicamente vía Firestore batch (validado por firestore.rules para platform_owner).
 */
export const crearEstudio = async (db, payload, options = {}) => {
  if (!payload || typeof payload !== 'object') {
    return { success: false, error: 'Datos del estudio inválidos.' };
  }

  const nombre = typeof payload.nombre === 'string' ? payload.nombre.trim() : '';
  const slug = normalizeSlug(payload.slug || nombre);
  const maxCamillas = payload.max_camillas !== undefined ? Number(payload.max_camillas) : DEFAULT_MAX_CAMILLAS;
  const preciosInput = payload.precios || DEFAULT_PRECIOS;
  const superadminEmail = typeof payload.superadminEmail === 'string'
    ? payload.superadminEmail.trim().toLowerCase()
    : '';
  const superadminNombre = typeof payload.superadminNombre === 'string'
    ? payload.superadminNombre.trim()
    : '';
  const superadminTelefono = typeof payload.superadminTelefono === 'string'
    ? payload.superadminTelefono.trim()
    : '';

  if (!nombre || nombre.length < 2) {
    return { success: false, error: 'El nombre del estudio es obligatorio.' };
  }
  if (!slug || slug.length < 2) {
    return { success: false, error: 'El slug del estudio es inválido.' };
  }
  if (!Number.isInteger(maxCamillas) || maxCamillas < 1 || maxCamillas > 50) {
    return { success: false, error: 'La cantidad de camillas debe ser un entero entre 1 y 50.' };
  }
  const checkPrecios = validarPrecios(preciosInput);
  if (!checkPrecios.valid) {
    return { success: false, error: checkPrecios.error };
  }
  if (!superadminEmail || !superadminEmail.includes('@')) {
    return { success: false, error: 'El email del dueño (superadmin) es obligatorio y debe ser válido.' };
  }
  if (!superadminNombre) {
    return { success: false, error: 'El nombre del dueño (superadmin) es obligatorio.' };
  }

  const horariosInput = payload.horarios_por_dia || HORARIOS_POR_DIA;
  const checkHorarios = validarHorariosPorDia(horariosInput);
  if (!checkHorarios.valid) {
    return { success: false, error: checkHorarios.error };
  }

  if (options.useCallable) {
    try {
      const fn = httpsCallable(functions, 'crearEstudio');
      const res = await fn({
        nombre,
        slug,
        max_camillas: maxCamillas,
        precios: checkPrecios.precios,
        horarios_por_dia: checkHorarios.horarios_por_dia,
        alias_bancario: (payload.alias_bancario || '').trim(),
        datos_pago_extra: payload.datos_pago_extra || { banco: '', titular: '', cbu: '' },
        superadminEmail,
        superadminNombre,
        superadminTelefono
      });
      return { success: true, estudioId: res.data?.estudioId || slug, data: res.data };
    } catch (error) {
      console.error('Error al invocar callable crearEstudio:', error);
      return { success: false, error: error.message };
    }
  }

  try {
    // Verificar unicidad del slug/ID
    const estudioId = slug;
    const estudioRef = doc(db, 'estudios', estudioId);
    const existingSnap = await getDoc(estudioRef);
    if (existingSnap.exists()) {
      return { success: false, error: `Ya existe un estudio con el slug "${slug}".` };
    }

    const slugQuery = query(collection(db, 'estudios'), where('slug', '==', slug));
    const slugSnap = await getDocs(slugQuery);
    if (!slugSnap.empty) {
      return { success: false, error: `El slug "${slug}" ya está en uso.` };
    }

    const ahoraIso = new Date().toISOString();
    const preRegistroRef = doc(db, 'estudios', estudioId, 'pre_registros', superadminEmail);

    const batch = writeBatch(db);
    batch.set(estudioRef, {
      nombre,
      slug,
      activo: true,
      alias_bancario: typeof payload.alias_bancario === 'string' ? payload.alias_bancario.trim() : '',
      datos_pago_extra: payload.datos_pago_extra || { banco: '', titular: '', cbu: '' },
      max_camillas: maxCamillas,
      horarios_por_dia: checkHorarios.horarios_por_dia,
      precios: checkPrecios.precios,
      whatsapp_habilitado: false,
      creadoEn: ahoraIso
    });
    batch.set(preRegistroRef, {
      nombre: superadminNombre,
      email: superadminEmail,
      telefono: superadminTelefono,
      rol: 'superadmin',
      estado: 'activo',
      fecha_registro: ahoraIso
    });

    await batch.commit();
    return { success: true, estudioId };
  } catch (error) {
    console.error('Error al crear estudio:', error);
    return { success: false, error: error.message };
  }
};

/**
 * Activa o pausa un estudio (solo platform_owner).
 */
export const cambiarEstadoEstudio = async (db, estudioId, activo, options = {}) => {
  if (!isValidEstudioId(estudioId)) {
    return { success: false, error: 'ID de estudio inválido.' };
  }
  if (typeof activo !== 'boolean') {
    return { success: false, error: 'El estado activo debe ser booleano.' };
  }

  if (options.useCallable) {
    try {
      const fn = httpsCallable(functions, 'actualizarEstadoEstudio');
      await fn({ estudioId, activo });
      return { success: true };
    } catch (error) {
      console.error('Error al invocar callable actualizarEstadoEstudio:', error);
      return { success: false, error: error.message };
    }
  }

  try {
    const estudioRef = doc(db, 'estudios', estudioId);
    const snap = await getDoc(estudioRef);
    if (!snap.exists()) {
      return { success: false, error: 'El estudio especificado no existe.' };
    }
    await updateDoc(estudioRef, { activo });
    return { success: true };
  } catch (error) {
    console.error('Error al cambiar estado del estudio:', error);
    return { success: false, error: error.message };
  }
};

/**
 * Consulta branding público mínimo de un estudio por slug vía Cloud Function callable `validarInvitacion`
 * (sin exponer PII ni permitir lectura anónima directa a Firestore).
 */
export const consultarEstudioPublicoPorSlug = async (slug) => {
  const cleanSlug = normalizeSlug(slug);
  if (!cleanSlug) return null;
  try {
    const fn = httpsCallable(functions, 'validarInvitacion');
    const res = await fn({ slug: cleanSlug });
    if (res.data?.exists) {
      return {
        estudioId: res.data.estudioId,
        nombre: res.data.nombre,
        slug: res.data.slug,
        activo: res.data.activo === true
      };
    }
    return null;
  } catch (error) {
    console.warn('No se pudo consultar branding público del estudio:', error);
    return null;
  }
};

/**
 * Obtiene las invitaciones (pre_registros) pendientes con rol 'superadmin' de un estudio
 * (uso exclusivo de platform_owner).
 */
export const obtenerInvitacionesSuperAdmin = async (db, estudioId) => {
  if (!isValidEstudioId(estudioId)) return [];
  try {
    const q = query(
      collection(db, 'estudios', estudioId, 'pre_registros'),
      where('rol', '==', 'superadmin')
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (error) {
    console.error('Error leyendo invitaciones de superadmin:', error);
    return [];
  }
};

/**
 * Reemplaza o crea la invitación pendiente del SuperAdmin inicial de un estudio
 * (borra atómicamente el email mal tipeado si se pasa emailAnterior).
 */
export const reemplazarInvitacionSuperAdmin = async (
  db,
  estudioId,
  { nuevoEmail, nombre, telefono = '', emailAnterior = null }
) => {
  if (!isValidEstudioId(estudioId)) {
    return { success: false, error: 'ID de estudio inválido.' };
  }
  const emailLimpio = typeof nuevoEmail === 'string' ? nuevoEmail.trim().toLowerCase() : '';
  const nombreLimpio = typeof nombre === 'string' ? nombre.trim() : '';
  const telefonoLimpio = typeof telefono === 'string' ? telefono.trim() : '';
  const anteriorLimpio = typeof emailAnterior === 'string' ? emailAnterior.trim().toLowerCase() : '';

  if (!emailLimpio || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(emailLimpio)) {
    return { success: false, error: 'Ingresá un email válido para el dueño del estudio.' };
  }
  if (nombreLimpio.length < 2) {
    return { success: false, error: 'El nombre del dueño debe tener al menos 2 caracteres.' };
  }

  try {
    const estudioRef = doc(db, 'estudios', estudioId);
    const estudioSnap = await getDoc(estudioRef);
    if (!estudioSnap.exists()) {
      return { success: false, error: 'Estudio no encontrado.' };
    }

    const batch = writeBatch(db);
    if (anteriorLimpio && anteriorLimpio !== emailLimpio) {
      const oldRef = doc(db, 'estudios', estudioId, 'pre_registros', anteriorLimpio);
      batch.delete(oldRef);
    }

    const newRef = doc(db, 'estudios', estudioId, 'pre_registros', emailLimpio);
    batch.set(newRef, {
      nombre: nombreLimpio,
      email: emailLimpio,
      telefono: telefonoLimpio,
      rol: 'superadmin',
      estado: 'activo',
      fecha_registro: new Date().toISOString()
    });

    await batch.commit();
    return { success: true, email: emailLimpio };
  } catch (error) {
    console.error('Error reemplazando invitación de superadmin:', error);
    return { success: false, error: error.message };
  }
};

/**
 * Guarda credenciales privadas de integraciones (ej. WhatsApp) exclusivamente vía Cloud Function callable,
 * escribiendo en estudios/{estudioId}/secretos/integraciones (inaccesible desde cliente).
 */
export const guardarSecretosIntegracion = async (estudioId, secretos) => {
  if (!isValidEstudioId(estudioId)) {
    return { success: false, error: 'ID de estudio inválido.' };
  }
  try {
    const fn = httpsCallable(functions, 'guardarSecretosEstudio');
    await fn({ estudioId, ...secretos });
    return { success: true };
  } catch (error) {
    console.error('Error al guardar secretos de integración:', error);
    return { success: false, error: error.message };
  }
};
