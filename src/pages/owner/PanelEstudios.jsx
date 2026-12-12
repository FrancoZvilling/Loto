import { useState, useEffect } from 'react';
import {
  Building2,
  Plus,
  Search,
  Power,
  LogOut,
  Check,
  Copy,
  Users,
  DollarSign,
  Link as LinkIcon,
  ShieldCheck,
  UserCog
} from 'lucide-react';
import { db } from '../../config/firebase';
import { useAuthStore } from '../../store/authStore';
import { toast, confirmDialog } from '../../store/uiStore';
import {
  suscribirEstudios,
  crearEstudio,
  cambiarEstadoEstudio,
  obtenerInvitacionesSuperAdmin,
  reemplazarInvitacionSuperAdmin,
  normalizeSlug,
  DEFAULT_PRECIOS,
  DEFAULT_MAX_CAMILLAS
} from '../../services/estudioService';
import Modal from '../../components/common/Modal';

const INITIAL_FORM = {
  nombre: '',
  slug: '',
  slugManual: false,
  max_camillas: DEFAULT_MAX_CAMILLAS,
  plan_4_clases: DEFAULT_PRECIOS.plan_4_clases,
  plan_8_clases: DEFAULT_PRECIOS.plan_8_clases,
  plan_12_clases: DEFAULT_PRECIOS.plan_12_clases,
  superadminNombre: '',
  superadminEmail: '',
  superadminTelefono: ''
};

export default function PanelEstudios() {
  const logout = useAuthStore((state) => state.logout);
  const user = useAuthStore((state) => state.user);

  const [estudios, setEstudios] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [filtroEstado, setFiltroEstado] = useState('todos'); // 'todos' | 'activos' | 'pausados'

  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [form, setForm] = useState(INITIAL_FORM);
  const [isSaving, setIsSaving] = useState(false);
  const [togglingId, setTogglingId] = useState(null);
  const [createdStudioInfo, setCreatedStudioInfo] = useState(null);

  // Modal: Corregir / Reemplazar invitación SuperAdmin inicial
  const [studioEditandoOwner, setStudioEditandoOwner] = useState(null);
  const [invitacionPendiente, setInvitacionPendiente] = useState(null);
  const [loadingOwnerInvite, setLoadingOwnerInvite] = useState(false);
  const [savingOwnerInvite, setSavingOwnerInvite] = useState(false);
  const [ownerForm, setOwnerForm] = useState({ nombre: '', email: '', telefono: '' });

  useEffect(() => {
    const unsub = suscribirEstudios(
      db,
      (lista) => {
        setEstudios(lista);
        setIsLoading(false);
      },
      () => {
        setIsLoading(false);
      }
    );
    return () => unsub();
  }, []);

  const estudiosFiltrados = estudios.filter((est) => {
    const q = searchTerm.trim().toLowerCase();
    const matchSearch =
      !q ||
      est.nombre.toLowerCase().includes(q) ||
      (est.slug || '').toLowerCase().includes(q);
    const matchEstado =
      filtroEstado === 'todos' ||
      (filtroEstado === 'activos' && est.activo) ||
      (filtroEstado === 'pausados' && !est.activo);
    return matchSearch && matchEstado;
  });

  const activosCount = estudios.filter((e) => e.activo).length;
  const pausadosCount = estudios.filter((e) => !e.activo).length;

  const handleNombreChange = (val) => {
    setForm((prev) => ({
      ...prev,
      nombre: val,
      slug: prev.slugManual ? prev.slug : normalizeSlug(val)
    }));
  };

  const handleSlugChange = (val) => {
    setForm((prev) => ({
      ...prev,
      slug: normalizeSlug(val),
      slugManual: true
    }));
  };

  const handleCrearEstudio = async (e) => {
    e.preventDefault();
    if (!form.nombre.trim() || !form.slug.trim()) {
      toast.warning('Completá el nombre y el slug del estudio.');
      return;
    }
    if (!form.superadminNombre.trim() || !form.superadminEmail.trim()) {
      toast.warning('Completá el nombre y email del dueño inicial (SuperAdmin).');
      return;
    }

    setIsSaving(true);
    try {
      const payload = {
        nombre: form.nombre.trim(),
        slug: form.slug.trim(),
        max_camillas: parseInt(form.max_camillas, 10),
        precios: {
          plan_4_clases: parseInt(form.plan_4_clases, 10),
          plan_8_clases: parseInt(form.plan_8_clases, 10),
          plan_12_clases: parseInt(form.plan_12_clases, 10)
        },
        superadminNombre: form.superadminNombre.trim(),
        superadminEmail: form.superadminEmail.trim().toLowerCase(),
        superadminTelefono: form.superadminTelefono.trim()
      };

      const res = await crearEstudio(db, payload);
      if (!res.success) {
        toast.error('Error al crear estudio: ' + res.error);
        return;
      }

      setCreatedStudioInfo({
        nombre: payload.nombre,
        slug: payload.slug,
        superadminEmail: payload.superadminEmail
      });
      setIsCreateModalOpen(false);
      setForm(INITIAL_FORM);
    } finally {
      setIsSaving(false);
    }
  };

  const handleToggleEstado = async (estudio) => {
    const nuevoEstado = !estudio.activo;
    const accion = nuevoEstado ? 'activar' : 'pausar';
    const detalle = nuevoEstado
      ? 'Sus usuarios volverán a poder operar con normalidad.'
      : 'Todos sus usuarios quedarán bloqueados y será excluido de los procesos automáticos.';

    const ok = await confirmDialog({
      title: `${nuevoEstado ? 'Activar' : 'Pausar'} estudio`,
      message: `¿Confirmás ${accion} el estudio "${estudio.nombre}"? ${detalle}`,
      confirmText: nuevoEstado ? 'Activar' : 'Pausar',
      variant: nuevoEstado ? 'success' : 'danger'
    });
    if (!ok) {
      return;
    }

    setTogglingId(estudio.id);
    try {
      const res = await cambiarEstadoEstudio(db, estudio.id, nuevoEstado);
      if (!res.success) {
        toast.error('Error al cambiar estado del estudio: ' + res.error);
      } else {
        toast.success(`Estudio "${estudio.nombre}" ${nuevoEstado ? 'activado' : 'pausado'}.`);
      }
    } finally {
      setTogglingId(null);
    }
  };

  const getRegistroUrl = (slug) => `${window.location.origin}/registro/${slug}`;

  const handleCopy = (text) => {
    navigator.clipboard.writeText(text);
    toast.success('Enlace copiado al portapapeles.');
  };

  const handleAbrirEditarOwner = async (estudio) => {
    setStudioEditandoOwner(estudio);
    setInvitacionPendiente(null);
    setOwnerForm({ nombre: '', email: '', telefono: '' });
    setLoadingOwnerInvite(true);
    try {
      const invitaciones = await obtenerInvitacionesSuperAdmin(db, estudio.id);
      const primera = invitaciones[0] || null;
      setInvitacionPendiente(primera);
      if (primera) {
        setOwnerForm({
          nombre: primera.nombre || '',
          email: primera.email || primera.id || '',
          telefono: primera.telefono || ''
        });
      }
    } finally {
      setLoadingOwnerInvite(false);
    }
  };

  const handleGuardarInvitacionOwner = async (e) => {
    e.preventDefault();
    if (!studioEditandoOwner) return;

    setSavingOwnerInvite(true);
    try {
      const res = await reemplazarInvitacionSuperAdmin(db, studioEditandoOwner.id, {
        nuevoEmail: ownerForm.email,
        nombre: ownerForm.nombre,
        telefono: ownerForm.telefono,
        emailAnterior: invitacionPendiente?.email || invitacionPendiente?.id || null
      });

      if (!res.success) {
        toast.error('Error al actualizar invitación: ' + res.error);
        return;
      }

      toast.success(`Invitación de SuperAdmin actualizada para ${res.email}.`);
      setStudioEditandoOwner(null);
    } finally {
      setSavingOwnerInvite(false);
    }
  };

  return (
    <div className="bg-gray-50 min-h-screen pb-16 font-sans">
      <header className="px-5 pt-8 pb-6 bg-white shadow-[0_4px_20px_-10px_rgba(0,0,0,0.05)] sticky top-0 z-20">
        <div className="max-w-5xl mx-auto">
          <div className="flex items-center justify-between mb-6">
            <div className="flex items-center">
              <div className="bg-gray-900 text-white p-3 rounded-2xl mr-4 shadow-sm">
                <ShieldCheck size={24} />
              </div>
              <div>
                <h1 className="text-2xl font-black text-gray-800">Panel de Plataforma</h1>
                <p className="text-sm font-semibold text-gray-500 mt-0.5">
                  Gestión de estudios SaaS · {user?.email}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={() => setIsCreateModalOpen(true)}
                className="bg-gray-900 hover:bg-gray-800 text-white px-4 py-2.5 rounded-xl font-bold text-sm flex items-center gap-2 shadow-sm active:scale-95 transition-transform"
              >
                <Plus size={18} />
                <span className="hidden sm:inline">Nuevo Estudio</span>
              </button>
              <button
                onClick={logout}
                className="bg-red-50 text-red-500 p-2.5 rounded-xl active:scale-95 transition-transform"
                title="Cerrar Sesión"
              >
                <LogOut size={20} />
              </button>
            </div>
          </div>

          {/* Resumen rápido */}
          <div className="grid grid-cols-3 gap-3 mb-4">
            <div className="bg-gray-50 rounded-xl p-3 border border-gray-100 text-center">
              <span className="block text-xl font-black text-gray-800">{estudios.length}</span>
              <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Total</span>
            </div>
            <div className="bg-green-50 rounded-xl p-3 border border-green-100 text-center">
              <span className="block text-xl font-black text-green-700">{activosCount}</span>
              <span className="text-[10px] font-bold uppercase tracking-wider text-green-600">Activos</span>
            </div>
            <div className="bg-red-50 rounded-xl p-3 border border-red-100 text-center">
              <span className="block text-xl font-black text-red-600">{pausadosCount}</span>
              <span className="text-[10px] font-bold uppercase tracking-wider text-red-500">Pausados</span>
            </div>
          </div>

          {/* Buscador y tabs */}
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="absolute left-3.5 top-3 text-gray-400" size={18} />
              <input
                type="text"
                placeholder="Buscar estudio por nombre o slug..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-10 pr-4 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-gray-800"
              />
            </div>
            <div className="flex bg-gray-100 p-1 rounded-xl">
              {['todos', 'activos', 'pausados'].map((tab) => (
                <button
                  key={tab}
                  onClick={() => setFiltroEstado(tab)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold capitalize transition-colors ${
                    filtroEstado === tab ? 'bg-white text-gray-800 shadow-sm' : 'text-gray-500'
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>
          </div>
        </div>
      </header>

      <main className="px-5 mt-6 max-w-5xl mx-auto space-y-4">
        {isLoading ? (
          <div className="bg-white rounded-2xl p-10 text-center border border-gray-100 text-gray-400 font-semibold">
            Cargando estudios...
          </div>
        ) : estudiosFiltrados.length === 0 ? (
          <div className="bg-white border-2 border-dashed border-gray-200 rounded-3xl p-12 text-center shadow-sm">
            <Building2 className="mx-auto text-gray-300 mb-3" size={44} />
            <p className="font-bold text-gray-700 text-lg">No hay estudios registrados</p>
            <p className="text-sm text-gray-500 mt-1">
              Creá el primer estudio con el botón &ldquo;Nuevo Estudio&rdquo; para comenzar.
            </p>
          </div>
        ) : (
          estudiosFiltrados.map((estudio) => (
            <div
              key={estudio.id}
              className="bg-white rounded-2xl p-5 shadow-sm border border-gray-100 flex flex-col gap-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div
                    className={`p-3 rounded-xl ${
                      estudio.activo ? 'bg-green-50 text-green-600' : 'bg-red-50 text-red-500'
                    }`}
                  >
                    <Building2 size={22} />
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-lg font-black text-gray-800">{estudio.nombre}</h2>
                      <span
                        className={`text-[10px] font-black uppercase tracking-wider px-2.5 py-0.5 rounded-full ${
                          estudio.activo
                            ? 'bg-green-100 text-green-700'
                            : 'bg-red-100 text-red-600'
                        }`}
                      >
                        {estudio.activo ? 'Activo' : 'Pausado'}
                      </span>
                    </div>
                    <p className="text-xs font-mono text-gray-500 mt-0.5">/{estudio.slug}</p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    onClick={() => handleAbrirEditarOwner(estudio)}
                    className="px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 bg-blue-50 text-[#3B4ED8] hover:bg-blue-100 border border-blue-100 transition-colors active:scale-95"
                    title="Corregir o reenviar invitación del SuperAdmin"
                  >
                    <UserCog size={14} />
                    <span>Dueño</span>
                  </button>
                  <button
                    onClick={() => handleToggleEstado(estudio)}
                    disabled={togglingId === estudio.id}
                    className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors active:scale-95 disabled:opacity-50 ${
                      estudio.activo
                        ? 'bg-red-50 text-red-600 hover:bg-red-100 border border-red-100'
                        : 'bg-green-50 text-green-700 hover:bg-green-100 border border-green-100'
                    }`}
                  >
                    <Power size={14} />
                    {togglingId === estudio.id
                      ? 'Actualizando...'
                      : estudio.activo
                        ? 'Pausar'
                        : 'Activar'}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                <div className="bg-gray-50 p-3 rounded-xl border border-gray-100 flex items-center gap-2 text-gray-600 font-semibold">
                  <Users size={15} className="text-gray-400" />
                  <span>{estudio.max_camillas} camillas</span>
                </div>
                <div className="bg-gray-50 p-3 rounded-xl border border-gray-100 flex items-center gap-2 text-gray-600 font-semibold">
                  <DollarSign size={15} className="text-gray-400" />
                  <span>
                    4c: ${(estudio.precios?.plan_4_clases || 0).toLocaleString('es-AR')} · 8c: $
                    {(estudio.precios?.plan_8_clases || 0).toLocaleString('es-AR')} · 12c: $
                    {(estudio.precios?.plan_12_clases || 0).toLocaleString('es-AR')}
                  </span>
                </div>
                <div className="bg-gray-50 p-3 rounded-xl border border-gray-100 flex items-center justify-between gap-2 text-gray-600">
                  <div className="flex items-center gap-1.5 truncate">
                    <LinkIcon size={14} className="text-gray-400 shrink-0" />
                    <span className="truncate font-mono text-[11px]">/registro/{estudio.slug}</span>
                  </div>
                  <button
                    onClick={() => handleCopy(getRegistroUrl(estudio.slug))}
                    className="text-gray-500 hover:text-gray-800 p-1 rounded"
                    title="Copiar enlace de registro"
                  >
                    <Copy size={14} />
                  </button>
                </div>
              </div>
            </div>
          ))
        )}
      </main>

      {/* Modal: Crear Nuevo Estudio */}
      <Modal
        isOpen={isCreateModalOpen}
        onClose={() => setIsCreateModalOpen(false)}
        title="Crear Nuevo Estudio"
      >
        <form onSubmit={handleCrearEstudio} className="space-y-4 py-1 max-h-[75vh] overflow-y-auto pr-1">
          <div>
            <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-1">
              Nombre del Estudio
            </label>
            <input
              type="text"
              required
              value={form.nombre}
              onChange={(e) => handleNombreChange(e.target.value)}
              placeholder="Ej. Estudio Zen Pilates"
              className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-gray-800"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-1">
                Slug (URL)
              </label>
              <input
                type="text"
                required
                value={form.slug}
                onChange={(e) => handleSlugChange(e.target.value)}
                placeholder="estudio-zen"
                className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-2.5 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-gray-800"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-1">
                Camillas Máx.
              </label>
              <input
                type="number"
                min={1}
                max={50}
                required
                value={form.max_camillas}
                onChange={(e) => setForm({ ...form, max_camillas: e.target.value })}
                className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-gray-800"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-1">
              Precios Iniciales ($)
            </label>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <span className="text-[10px] font-bold text-gray-400">4 clases</span>
                <input
                  type="number"
                  min={1}
                  required
                  value={form.plan_4_clases}
                  onChange={(e) => setForm({ ...form, plan_4_clases: e.target.value })}
                  className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-800"
                />
              </div>
              <div>
                <span className="text-[10px] font-bold text-gray-400">8 clases</span>
                <input
                  type="number"
                  min={1}
                  required
                  value={form.plan_8_clases}
                  onChange={(e) => setForm({ ...form, plan_8_clases: e.target.value })}
                  className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-800"
                />
              </div>
              <div>
                <span className="text-[10px] font-bold text-gray-400">12 clases</span>
                <input
                  type="number"
                  min={1}
                  required
                  value={form.plan_12_clases}
                  onChange={(e) => setForm({ ...form, plan_12_clases: e.target.value })}
                  className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-800"
                />
              </div>
            </div>
          </div>

          <div className="pt-2 border-t border-gray-100 space-y-3">
            <h4 className="text-xs font-black text-gray-700 uppercase tracking-wider">
              Primer Dueño / SuperAdmin del Estudio
            </h4>
            <div>
              <label className="block text-xs font-bold text-gray-500 mb-1">Nombre Completo</label>
              <input
                type="text"
                required
                value={form.superadminNombre}
                onChange={(e) => setForm({ ...form, superadminNombre: e.target.value })}
                placeholder="Ej. Ana Pérez"
                className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-gray-800"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-gray-500 mb-1">Email</label>
              <input
                type="email"
                required
                value={form.superadminEmail}
                onChange={(e) =>
                  setForm({
                    ...form,
                    superadminEmail: e.target.value.split(' ')[0].replace(/\s/g, '').toLowerCase()
                  })
                }
                placeholder="dueno@gmail.com"
                className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-gray-800"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-gray-500 mb-1">Teléfono (opcional)</label>
              <input
                type="tel"
                value={form.superadminTelefono}
                onChange={(e) => setForm({ ...form, superadminTelefono: e.target.value })}
                placeholder="Ej. 3541123456"
                className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-gray-800"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={isSaving}
            className="w-full bg-gray-900 text-white font-bold py-3.5 rounded-xl shadow-md active:scale-[0.98] transition-transform disabled:opacity-60"
          >
            {isSaving ? 'Creando estudio...' : 'Crear Estudio e Invitar Dueño'}
          </button>
        </form>
      </Modal>

      {/* Modal: Estudio Creado */}
      <Modal
        isOpen={!!createdStudioInfo}
        onClose={() => setCreatedStudioInfo(null)}
        title=""
      >
        {createdStudioInfo && (
          <div className="flex flex-col items-center text-center py-4 space-y-4">
            <Check size={64} className="text-green-600 bg-green-50 p-3 rounded-full" />
            <h3 className="text-xl font-black text-gray-800">Estudio Creado</h3>
            <p className="text-sm text-gray-600">
              <strong>{createdStudioInfo.nombre}</strong> está activo y se creó la invitación de
              SuperAdmin para <strong>{createdStudioInfo.superadminEmail}</strong>.
            </p>
            <div className="w-full bg-gray-50 border border-gray-200 rounded-xl p-3 flex items-center justify-between gap-2">
              <span className="text-xs font-mono text-gray-700 truncate">
                {getRegistroUrl(createdStudioInfo.slug)}
              </span>
              <button
                onClick={() => handleCopy(getRegistroUrl(createdStudioInfo.slug))}
                className="p-2 bg-white border border-gray-200 rounded-lg text-gray-700 hover:bg-gray-100 shrink-0"
              >
                <Copy size={16} />
              </button>
            </div>
            <button
              onClick={() => setCreatedStudioInfo(null)}
              className="w-full py-3 bg-gray-900 text-white font-bold rounded-xl"
            >
              Listo
            </button>
          </div>
        )}
      </Modal>

      {/* Modal: Corregir o Reenviar Invitación SuperAdmin */}
      <Modal
        isOpen={Boolean(studioEditandoOwner)}
        onClose={() => setStudioEditandoOwner(null)}
        title={studioEditandoOwner ? `Dueño: ${studioEditandoOwner.nombre}` : 'Invitación SuperAdmin'}
      >
        {studioEditandoOwner && (
          <div className="py-1 space-y-4">
            {loadingOwnerInvite ? (
              <div className="py-8 text-center text-sm font-semibold text-gray-400">
                Consultando invitación...
              </div>
            ) : (
              <form onSubmit={handleGuardarInvitacionOwner} className="space-y-4">
                {invitacionPendiente ? (
                  <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-800 font-medium">
                    Invitación pendiente actual:{' '}
                    <strong className="font-mono">{invitacionPendiente.email || invitacionPendiente.id}</strong>.
                    Si cambiás el correo, se eliminará la invitación anterior automáticamente.
                  </div>
                ) : (
                  <div className="bg-blue-50 border border-blue-100 rounded-xl p-3 text-xs text-blue-800 font-medium">
                    No hay invitaciones pendientes de SuperAdmin (el dueño inicial ya se registró). Podés enviar una nueva invitación de SuperAdmin si necesitás sumar o reemplazar un propietario.
                  </div>
                )}

                <div>
                  <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-1">
                    Nombre del Dueño
                  </label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    value={ownerForm.nombre}
                    onChange={(e) => setOwnerForm({ ...ownerForm, nombre: e.target.value })}
                    placeholder="Ej. Ana García"
                    className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#3B4ED8]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-1">
                    Email del Dueño (SuperAdmin)
                  </label>
                  <input
                    type="email"
                    required
                    value={ownerForm.email}
                    onChange={(e) => setOwnerForm({ ...ownerForm, email: e.target.value.trim().toLowerCase() })}
                    placeholder="Ej. ana@gmail.com"
                    className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#3B4ED8]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-1">
                    Teléfono (opcional)
                  </label>
                  <input
                    type="tel"
                    value={ownerForm.telefono}
                    onChange={(e) => setOwnerForm({ ...ownerForm, telefono: e.target.value })}
                    placeholder="Ej. 3541123456"
                    className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#3B4ED8]"
                  />
                </div>

                <div className="bg-gray-50 border border-gray-200 rounded-xl p-3 flex items-center justify-between gap-2">
                  <span className="text-xs font-mono text-gray-600 truncate">
                    {getRegistroUrl(studioEditandoOwner.slug)}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopy(getRegistroUrl(studioEditandoOwner.slug))}
                    className="p-1.5 bg-white border border-gray-200 rounded-lg text-gray-700 hover:bg-gray-100 shrink-0"
                    title="Copiar enlace de registro"
                  >
                    <Copy size={14} />
                  </button>
                </div>

                <div className="flex gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => setStudioEditandoOwner(null)}
                    disabled={savingOwnerInvite}
                    className="flex-1 py-3 bg-gray-100 text-gray-600 font-bold rounded-xl text-sm hover:bg-gray-200 transition-colors"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={savingOwnerInvite}
                    className="flex-1 py-3 bg-[#3B4ED8] text-white font-bold rounded-xl text-sm hover:bg-[#24338F] transition-colors disabled:opacity-60"
                  >
                    {savingOwnerInvite
                      ? 'Guardando...'
                      : invitacionPendiente
                        ? 'Actualizar Invitación'
                        : 'Crear Invitación'}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
