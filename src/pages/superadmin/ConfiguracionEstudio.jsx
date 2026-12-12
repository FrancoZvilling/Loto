import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Settings,
  ChevronLeft,
  Save,
  Building2,
  CreditCard,
  Clock,
  DollarSign,
  Plus,
  X,
  Copy,
  Link as LinkIcon,
  MessageSquare
} from 'lucide-react';
import { db } from '../../config/firebase';
import { useAuthStore } from '../../store/authStore';
import { toast } from '../../store/uiStore';
import {
  actualizarConfigEstudio,
  ALLOWED_DAYS,
  DEFAULT_PRECIOS,
  DEFAULT_MAX_CAMILLAS
} from '../../services/estudioService';
import { HORARIOS_POR_DIA } from '../../utils/calendarUtils';

export default function ConfiguracionEstudio() {
  const navigate = useNavigate();
  const { estudioId, estudioActual } = useAuthStore();

  const [nombre, setNombre] = useState('');
  const [maxCamillas, setMaxCamillas] = useState(DEFAULT_MAX_CAMILLAS);
  const [aliasBancario, setAliasBancario] = useState('');
  const [banco, setBanco] = useState('');
  const [titular, setTitular] = useState('');
  const [cbu, setCbu] = useState('');
  const [precios, setPrecios] = useState({ ...DEFAULT_PRECIOS });
  const [horariosPorDia, setHorariosPorDia] = useState({ ...HORARIOS_POR_DIA });
  const [nuevaHoraPorDia, setNuevaHoraPorDia] = useState({});

  const [isSaving, setIsSaving] = useState(false);
  const [savedFeedback, setSavedFeedback] = useState(false);

  useEffect(() => {
    if (!estudioActual) return;
    setNombre(estudioActual.nombre || '');
    setMaxCamillas(estudioActual.max_camillas || DEFAULT_MAX_CAMILLAS);
    setAliasBancario(estudioActual.alias_bancario || '');

    const extra = estudioActual.datos_pago_extra;
    if (extra && typeof extra === 'object') {
      setBanco(extra.banco || '');
      setTitular(extra.titular || '');
      setCbu(extra.cbu || '');
    } else if (typeof extra === 'string') {
      setBanco(extra);
      setTitular('');
      setCbu('');
    }

    setPrecios({
      ...DEFAULT_PRECIOS,
      ...(estudioActual.precios || {})
    });

    const baseHorarios = {};
    for (const dia of ALLOWED_DAYS) {
      baseHorarios[dia] = Array.isArray(estudioActual.horarios_por_dia?.[dia])
        ? [...estudioActual.horarios_por_dia[dia]]
        : [];
    }
    setHorariosPorDia(baseHorarios);
  }, [estudioActual]);

  const handleAgregarHora = (dia) => {
    const raw = (nuevaHoraPorDia[dia] || '').trim();
    if (!/^\d{2}:\d{2}$/.test(raw)) {
      toast.warning('Ingresá un horario válido en formato HH:MM (ej: 09:00 o 18:30).');
      return;
    }
    const [hh, mm] = raw.split(':').map(Number);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) {
      toast.warning('Horario fuera de rango.');
      return;
    }

    setHorariosPorDia((prev) => {
      const actuales = prev[dia] || [];
      if (actuales.includes(raw)) return prev;
      return {
        ...prev,
        [dia]: [...actuales, raw].sort((a, b) => a.localeCompare(b))
      };
    });
    setNuevaHoraPorDia((prev) => ({ ...prev, [dia]: '' }));
  };

  const handleEliminarHora = (dia, hora) => {
    setHorariosPorDia((prev) => ({
      ...prev,
      [dia]: (prev[dia] || []).filter((h) => h !== hora)
    }));
  };

  const handleGuardar = async (e) => {
    e.preventDefault();
    if (!estudioId) return;

    setIsSaving(true);
    setSavedFeedback(false);
    try {
      const res = await actualizarConfigEstudio(db, estudioId, {
        nombre: nombre.trim(),
        max_camillas: parseInt(maxCamillas, 10),
        alias_bancario: aliasBancario.trim(),
        datos_pago_extra: {
          banco: banco.trim(),
          titular: titular.trim(),
          cbu: cbu.trim()
        },
        precios: {
          plan_4_clases: parseInt(precios.plan_4_clases, 10),
          plan_8_clases: parseInt(precios.plan_8_clases, 10),
          plan_12_clases: parseInt(precios.plan_12_clases, 10)
        },
        horarios_por_dia: horariosPorDia
      });

      if (!res.success) {
        toast.error('Error al guardar configuración: ' + res.error);
        return;
      }

      toast.success('Configuración guardada correctamente.');
      setSavedFeedback(true);
      setTimeout(() => setSavedFeedback(false), 3000);
    } finally {
      setIsSaving(false);
    }
  };

  const registroUrl = estudioActual?.slug
    ? `${window.location.origin}/registro/${estudioActual.slug}`
    : '';

  return (
    <div className="bg-gray-50 min-h-screen pb-28 font-sans">
      <header className="px-5 pt-8 pb-5 bg-white shadow-[0_4px_20px_-10px_rgba(0,0,0,0.05)] sticky top-0 z-20 flex items-center justify-between">
        <div className="flex items-center">
          <button
            onClick={() => navigate(-1)}
            className="mr-3 p-2 bg-gray-100 rounded-full text-gray-600 active:scale-95 transition-transform"
          >
            <ChevronLeft size={20} />
          </button>
          <div className="bg-primary-pagos bg-opacity-10 p-2.5 rounded-full text-primary-pagos mr-3">
            <Settings size={20} />
          </div>
          <div>
            <h1 className="text-xl font-black text-gray-800">Configuración del Estudio</h1>
            <p className="text-xs font-semibold text-gray-500">{estudioActual?.nombre}</p>
          </div>
        </div>
      </header>

      <form onSubmit={handleGuardar} className="px-5 mt-6 space-y-6 max-w-3xl mx-auto">
        {/* Enlace de Invitación */}
        {registroUrl && (
          <section className="bg-white p-5 rounded-2xl shadow-sm border border-gray-100 space-y-2">
            <div className="flex items-center gap-2 text-gray-800 font-bold text-sm">
              <LinkIcon size={16} className="text-primary-turnos" />
              <span>Enlace de Registro de tu Estudio</span>
            </div>
            <p className="text-xs text-gray-500">
              Compartí este enlace con tus alumnos y profesores pre-cargados para que creen su cuenta.
            </p>
            <div className="flex items-center justify-between gap-2 bg-gray-50 border border-gray-200 rounded-xl p-3">
              <span className="text-xs font-mono text-gray-700 truncate">{registroUrl}</span>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(registroUrl);
                  toast.success('¡Enlace copiado!');
                }}
                className="p-2 bg-white border border-gray-200 rounded-lg text-gray-700 hover:bg-gray-100 shrink-0"
              >
                <Copy size={15} />
              </button>
            </div>
          </section>
        )}

        {/* Datos Generales */}
        <section className="bg-white p-5 rounded-2xl shadow-sm border border-gray-100 space-y-4">
          <div className="flex items-center gap-2 text-gray-800 font-bold">
            <Building2 size={18} className="text-primary-pagos" />
            <h2>Datos Generales</h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="sm:col-span-2">
              <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-1.5">
                Nombre del Estudio
              </label>
              <input
                type="text"
                required
                value={nombre}
                onChange={(e) => setNombre(e.target.value)}
                className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-primary-pagos"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-1.5">
                Camillas Disponibles
              </label>
              <input
                type="number"
                min={1}
                max={50}
                required
                value={maxCamillas}
                onChange={(e) => setMaxCamillas(e.target.value)}
                className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 text-sm font-bold focus:outline-none focus:ring-2 focus:ring-primary-pagos"
              />
            </div>
          </div>
        </section>

        {/* Datos Bancarios */}
        <section className="bg-white p-5 rounded-2xl shadow-sm border border-gray-100 space-y-4">
          <div className="flex items-center gap-2 text-gray-800 font-bold">
            <CreditCard size={18} className="text-primary-pagos" />
            <h2>Datos de Transferencia</h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-1.5">
                Alias Bancario
              </label>
              <input
                type="text"
                value={aliasBancario}
                onChange={(e) => setAliasBancario(e.target.value)}
                placeholder="Ej. mi.estudio.pilates"
                className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-primary-pagos"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-1.5">
                Banco / Billetera
              </label>
              <input
                type="text"
                value={banco}
                onChange={(e) => setBanco(e.target.value)}
                placeholder="Ej. Mercado Pago / Galicia"
                className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-primary-pagos"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-1.5">
                Titular
              </label>
              <input
                type="text"
                value={titular}
                onChange={(e) => setTitular(e.target.value)}
                placeholder="Nombre y Apellido"
                className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-primary-pagos"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-1.5">
                CBU / CVU
              </label>
              <input
                type="text"
                value={cbu}
                onChange={(e) => setCbu(e.target.value)}
                placeholder="22 dígitos"
                className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary-pagos"
              />
            </div>
          </div>
        </section>

        {/* Precios de Planes */}
        <section className="bg-white p-5 rounded-2xl shadow-sm border border-gray-100 space-y-4">
          <div className="flex items-center gap-2 text-gray-800 font-bold">
            <DollarSign size={18} className="text-primary-pagos" />
            <h2>Precios de Planes Mensuales</h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {[
              { key: 'plan_4_clases', label: 'Plan 4 Clases (1x sem)' },
              { key: 'plan_8_clases', label: 'Plan 8 Clases (2x sem)' },
              { key: 'plan_12_clases', label: 'Plan 12 Clases (3x sem)' }
            ].map((item) => (
              <div key={item.key}>
                <label className="block text-xs font-bold text-gray-500 mb-1.5">{item.label}</label>
                <input
                  type="number"
                  min={1}
                  required
                  value={precios[item.key] || ''}
                  onChange={(e) => setPrecios({ ...precios, [item.key]: e.target.value })}
                  className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 text-sm font-bold focus:outline-none focus:ring-2 focus:ring-primary-pagos"
                />
              </div>
            ))}
          </div>
        </section>

        {/* Grilla de Horarios */}
        <section className="bg-white p-5 rounded-2xl shadow-sm border border-gray-100 space-y-4">
          <div className="flex items-center gap-2 text-gray-800 font-bold">
            <Clock size={18} className="text-primary-turnos" />
            <h2>Grilla de Horarios Semanal</h2>
          </div>
          <p className="text-xs text-gray-500">
            Definí los horarios habilitados para cada día. Si un día queda vacío no se mostrará en la grilla de alta.
          </p>

          <div className="space-y-4">
            {ALLOWED_DAYS.map((dia) => {
              const horas = horariosPorDia[dia] || [];
              return (
                <div key={dia} className="bg-gray-50 p-4 rounded-xl border border-gray-100 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="font-bold text-sm text-gray-800">{dia}</h3>
                    <div className="flex items-center gap-2">
                      <input
                        type="time"
                        value={nuevaHoraPorDia[dia] || ''}
                        onChange={(e) =>
                          setNuevaHoraPorDia((prev) => ({ ...prev, [dia]: e.target.value }))
                        }
                        className="bg-white border border-gray-200 rounded-lg px-2.5 py-1.5 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-primary-turnos"
                      />
                      <button
                        type="button"
                        onClick={() => handleAgregarHora(dia)}
                        className="bg-primary-turnos text-white px-2.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 active:scale-95"
                      >
                        <Plus size={14} />
                        Agregar
                      </button>
                    </div>
                  </div>

                  {horas.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                      {horas.map((hora) => (
                        <span
                          key={hora}
                          className="inline-flex items-center gap-1.5 bg-white border border-gray-200 text-gray-700 text-xs font-bold px-3 py-1.5 rounded-lg shadow-xs"
                        >
                          {hora} hs
                          <button
                            type="button"
                            onClick={() => handleEliminarHora(dia, hora)}
                            className="text-gray-400 hover:text-red-500"
                            title="Quitar horario"
                          >
                            <X size={13} />
                          </button>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-gray-400 italic">Cerrado / sin horarios habilitados</p>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Integración WhatsApp (Próximamente) */}
        <section className="bg-white p-5 rounded-2xl shadow-sm border border-gray-100 space-y-3 opacity-90">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-gray-800 font-bold">
              <MessageSquare size={18} className="text-green-600" />
              <h2>Conexión con WhatsApp</h2>
            </div>
            <span className="bg-amber-100 text-amber-700 text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-full">
              Próximamente
            </span>
          </div>
          <p className="text-xs text-gray-500 leading-relaxed">
            Esta función será implementada próximamente. En futuras actualizaciones podrás conectar WhatsApp para enviar recordatorios de vencimiento y comprobantes de pago de forma automática a tus alumnos.
          </p>
        </section>

        <div className="pt-2">
          <button
            type="submit"
            disabled={isSaving}
            className="w-full bg-primary-pagos text-white font-bold py-4 rounded-2xl shadow-md active:scale-[0.98] transition-transform flex items-center justify-center gap-2 disabled:opacity-60"
          >
            <Save size={20} />
            {isSaving ? 'Guardando cambios...' : savedFeedback ? '¡Configuración guardada!' : 'Guardar Configuración'}
          </button>
        </div>
      </form>
    </div>
  );
}
