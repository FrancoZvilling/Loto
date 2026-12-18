/**
 * Módulo de integración con WasenderAPI (multi-estudio).
 * Limpieza estricta de teléfonos argentinos y envío seguro de mensajes.
 * Si un estudio tiene whatsapp_habilitado !== true o no tiene API key configurada,
 * los envíos se omiten limpiamente sin fallar.
 */

const DEFAULT_WASENDER_URL = 'https://www.wasenderapi.com/api/send-message';
const ALLOWED_WASENDER_HOSTS = new Set(['www.wasenderapi.com', 'wasenderapi.com']);

/**
 * Valida que la URL de WasenderAPI use exclusivamente HTTPS y pertenezca al dominio oficial
 * (previene ataques SSRF hacia endpoints internos de GCP o hosts arbitrarios).
 */
function isValidWasenderUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (!ALLOWED_WASENDER_HOSTS.has(parsed.hostname.toLowerCase())) return false;
    return true;
  } catch {
    return false;
  }
}

function sanitizeArgentinePhone(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let digits = raw.replace(/\D/g, '');
  if (!digits) return null;

  // Si empieza con prefijo internacional argentino
  if (digits.startsWith('549')) {
    digits = digits.slice(3);
  } else if (digits.startsWith('54')) {
    digits = digits.slice(2);
    if (digits.startsWith('9')) digits = digits.slice(1);
  }

  // Quitar el 0 de prefijo de larga distancia si está presente
  if (digits.startsWith('0')) {
    digits = digits.slice(1);
  }

  // Si tiene exactamente 10 dígitos (ej: 3541225588 o 1122334455), es válido directo
  if (digits.length === 10) {
    return '549' + digits;
  }

  // Si tiene 12 dígitos e incluye '15' correspondiente a celulares locales (prefijo móvil)
  if (digits.length === 12) {
    // Código de área de 2 dígitos (ej: 11 15 xxxxxxxx)
    if (digits.slice(2, 4) === '15') {
      const res = digits.slice(0, 2) + digits.slice(4);
      if (res.length === 10) return '549' + res;
    }
    // Código de área de 3 dígitos (ej: 351 15 xxxxxxx)
    if (digits.slice(3, 5) === '15') {
      const res = digits.slice(0, 3) + digits.slice(5);
      if (res.length === 10) return '549' + res;
    }
    // Código de área de 4 dígitos (ej: 3541 15 xxxxxx)
    if (digits.slice(4, 6) === '15') {
      const res = digits.slice(0, 4) + digits.slice(6);
      if (res.length === 10) return '549' + res;
    }
  }

  return null;
}

/**
 * Obtiene las credenciales privadas de WasenderAPI de un estudio desde
 * estudios/{estudioId}/secretos/integraciones (con fallback opcional a process.env).
 * Devuelve null si el estudio tiene WhatsApp deshabilitado o sin clave configurada.
 */
async function getStudioWhatsAppCredentials(db, estudioId, estudioData) {
  if (!estudioData || estudioData.whatsapp_habilitado !== true) {
    return null;
  }

  let apiKey = null;
  let apiUrl = null;

  try {
    const secretSnap = await db
      .collection('estudios')
      .doc(estudioId)
      .collection('secretos')
      .doc('integraciones')
      .get();

    if (secretSnap.exists) {
      const secretData = secretSnap.data() || {};
      if (typeof secretData.wasender_api_key === 'string' && secretData.wasender_api_key.trim()) {
        apiKey = secretData.wasender_api_key.trim();
      }
      if (typeof secretData.wasender_api_url === 'string' && secretData.wasender_api_url.trim()) {
        const candidateUrl = secretData.wasender_api_url.trim();
        if (isValidWasenderUrl(candidateUrl)) {
          apiUrl = candidateUrl;
        } else {
          console.warn(`[Wasender] URL de integración rechazada por seguridad en estudio ${estudioId}. Usando URL por defecto.`);
        }
      }
    }
  } catch (err) {
    console.error(`[Wasender] Error leyendo secretos de integraciones para estudio ${estudioId}:`, err);
  }

  if (!apiKey && process.env.WASENDER_API_KEY) {
    apiKey = process.env.WASENDER_API_KEY.trim();
  }
  if (!apiUrl) {
    apiUrl = (process.env.WASENDER_API_URL || DEFAULT_WASENDER_URL).trim();
  }

  if (!apiKey) {
    return null;
  }

  return { apiKey, apiUrl };
}

/**
 * Envía un mensaje de texto por WhatsApp a través de WasenderAPI.
 * @param {string} rawPhone - Número de teléfono tal cual está guardado en la base de datos
 * @param {string} text - Contenido del mensaje de texto
 * @param {{ apiKey?: string, apiUrl?: string }} [credentials] - Credenciales opcionales del estudio
 * @returns {Promise<{success: boolean, skipped?: boolean, error?: string, data?: any}>}
 */
async function sendWhatsAppMessage(rawPhone, text, credentials = {}) {
  const sanitized = sanitizeArgentinePhone(rawPhone);
  if (!sanitized) {
    console.warn(`[Wasender] Teléfono inválido o incompleto: "${rawPhone}"`);
    return { success: false, error: 'Número de teléfono inválido o incompleto' };
  }

  const apiKey = (credentials && credentials.apiKey) || process.env.WASENDER_API_KEY;
  const apiUrl = (credentials && credentials.apiUrl) || process.env.WASENDER_API_URL || DEFAULT_WASENDER_URL;

  if (!apiKey) {
    return { success: false, skipped: true, error: 'Falta clave de API de WhatsApp' };
  }
  if (!isValidWasenderUrl(apiUrl)) {
    console.error(`[Wasender] Intento bloqueado de envío a URL no permitida: "${apiUrl}"`);
    return { success: false, error: 'URL de WasenderAPI no permitida' };
  }

  try {
    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify({
        to: sanitized,
        text: text
      })
    });

    const data = await response.json().catch(() => null);

    if (!response.ok) {
      console.error('[Wasender] Error devuelto por WasenderAPI:', response.status, data);
      const errorMsg = (data && (data.error || data.message)) || `HTTP ${response.status}`;
      return { success: false, status: response.status, error: errorMsg, data };
    }

    console.log(`[Wasender] Mensaje enviado correctamente a ${sanitized}`);
    return { success: true, data };
  } catch (error) {
    console.error('[Wasender] Error de red o conexión al enviar WhatsApp:', error);
    return { success: false, error: error.message };
  }
}

module.exports = {
  isValidWasenderUrl,
  sanitizeArgentinePhone,
  getStudioWhatsAppCredentials,
  sendWhatsAppMessage
};
