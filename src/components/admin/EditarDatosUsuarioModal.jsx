import { useState, useEffect } from 'react';
import { Save, Mail } from 'lucide-react';
import Modal from '../common/Modal';
import { db } from '../../config/firebase';
import { actualizarDatosUsuario } from '../../services/authService';
import { useAuthStore } from '../../store/authStore';
import { toast } from '../../store/uiStore';

export default function EditarDatosUsuarioModal({ isOpen, onClose, usuario }) {
  const estudioId = useAuthStore((state) => state.estudioId);
  const [nombre, setNombre] = useState('');
  const [telefono, setTelefono] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (isOpen && usuario) {
      setNombre(usuario.nombre || '');
      setTelefono(usuario.telefono || '');
    }
  }, [isOpen, usuario]);

  if (!usuario) return null;

  const handleGuardar = async (e) => {
    e.preventDefault();
    const nombreLimpio = nombre.trim();
    if (nombreLimpio.length < 2) {
      toast.warning('El nombre debe tener al menos 2 caracteres.');
      return;
    }

    try {
      setIsSaving(true);
      const res = await actualizarDatosUsuario(
        db,
        estudioId,
        usuario.id,
        { nombre: nombreLimpio, telefono: telefono.trim() },
        Boolean(usuario.isPreRegistro)
      );
      if (!res.success) {
        toast.error('Error al guardar los datos: ' + res.error);
        return;
      }
      toast.success('Datos actualizados correctamente.');
      onClose();
    } catch (error) {
      console.error('Error actualizando usuario:', error);
      toast.error('Ocurrió un error al actualizar los datos.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Editar datos">
      <form onSubmit={handleGuardar} className="space-y-4 py-2">
        <div>
          <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-2">
            Email
          </label>
          <div className="w-full bg-gray-100 border border-gray-200 rounded-xl px-4 py-3 text-gray-500 text-sm font-medium flex items-center gap-2">
            <Mail size={16} className="shrink-0 opacity-70" />
            <span className="truncate">{usuario.email}</span>
          </div>
          {usuario.isPreRegistro && (
            <p className="text-[11px] text-gray-400 mt-1.5 font-medium">
              Si el email tiene un error de tipeo, eliminá esta invitación pendiente y volvé a cargarla.
            </p>
          )}
        </div>

        <div>
          <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-2">
            Nombre Completo
          </label>
          <input
            type="text"
            value={nombre}
            onChange={(e) => setNombre(e.target.value)}
            required
            minLength={2}
            className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-primary-turnos focus:bg-white transition-colors"
            placeholder="Ej. Laura Gómez"
          />
        </div>

        <div>
          <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-2">
            Teléfono
          </label>
          <input
            type="tel"
            value={telefono}
            onChange={(e) => setTelefono(e.target.value)}
            className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-primary-turnos focus:bg-white transition-colors"
            placeholder="Opcional"
          />
        </div>

        <button
          type="submit"
          disabled={isSaving}
          className="w-full bg-primary-turnos text-white font-bold py-4 rounded-xl shadow-md active:scale-95 transition-transform flex items-center justify-center gap-2 disabled:opacity-70 disabled:cursor-not-allowed mt-4"
        >
          {isSaving ? (
            <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
          ) : (
            <>
              <Save size={18} />
              Guardar cambios
            </>
          )}
        </button>
      </form>
    </Modal>
  );
}
