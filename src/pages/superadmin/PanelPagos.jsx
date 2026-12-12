import { useState, useMemo } from 'react';
import { useAdminStore } from '../../store/adminStore';
import { useAuthStore } from '../../store/authStore';
import { toast, confirmDialog } from '../../store/uiStore';
import { db } from '../../config/firebase';
import {
  registrarPagoAlumno,
  actualizarPrecios,
  actualizarNotaPagoAlumno,
  ajustarAbonoAlumno,
  anularPagoAlumno
} from '../../services/turnosService';
import { calcularEstadoPago } from '../../utils/calendarUtils';
import { DollarSign, AlertTriangle, XCircle, Search, Filter, CheckCircle, Settings, Users, Edit3, SlidersHorizontal, History, RotateCcw } from 'lucide-react';
import Modal from '../../components/common/Modal';

export default function PanelPagos() {
  const estudioId = useAuthStore(state => state.estudioId);
  const estudioActual = useAuthStore(state => state.estudioActual);
  const { usuarios, pagosHistorial, precios } = useAdminStore();

  const [vistaActiva, setVistaActiva] = useState('alumnos'); // 'alumnos' | 'historial'
  const [searchTerm, setSearchTerm] = useState('');
  const [filterStatus, setFilterStatus] = useState('todos');
  const [isProcessing, setIsProcessing] = useState(false);

  // Modal de Pago
  const [isPagoModalOpen, setIsPagoModalOpen] = useState(false);
  const [alumnoSeleccionado, setAlumnoSeleccionado] = useState(null);

  // Modal de Ajuste Manual de Abono
  const [isAjusteModalOpen, setIsAjusteModalOpen] = useState(false);
  const [alumnoAjuste, setAlumnoAjuste] = useState(null);
  const [ajusteVencimiento, setAjusteVencimiento] = useState('');
  const [ajusteClases, setAjusteClases] = useState(0);

  // Modal de Configuracion
  const [isConfigModalOpen, setIsConfigModalOpen] = useState(false);
  const [nuevoPrecio4, setNuevoPrecio4] = useState(precios?.plan_4_clases || 0);
  const [nuevoPrecio8, setNuevoPrecio8] = useState(precios?.plan_8_clases || 0);
  const [nuevoPrecio12, setNuevoPrecio12] = useState(precios?.plan_12_clases || 0);

  // Modal de Notas
  const [isNotaModalOpen, setIsNotaModalOpen] = useState(false);
  const [alumnoNota, setAlumnoNota] = useState(null);
  const [textoNota, setTextoNota] = useState('');

  // Calcular fechas para filtros de mes
  const d = new Date();
  const utc = d.getTime() + (d.getTimezoneOffset() * 60000);
  const todayDate = new Date(utc + (3600000 * -3));
  todayDate.setHours(0, 0, 0, 0);

  const mesActualNumber = todayDate.getMonth();
  const anioActualNumber = todayDate.getFullYear();

  // Stats y Mapeo Dinamico
  const alumnosProcesados = useMemo(() => {
    return usuarios.filter(u => u.rol === 'alumno').map(u => {
      const { estado, diasRestantes } = calcularEstadoPago(u.vencimiento_pago);

      return {
        ...u,
        estado_pago: estado,
        diasRestantes
      };
    });
  }, [usuarios]);

  const pendientesCount = alumnosProcesados.filter(a => a.estado_pago === 'pendiente').length;
  const vencidosCount = alumnosProcesados.filter(a => a.estado_pago === 'vencido').length;

  const totalCobrado = useMemo(() => {
    return pagosHistorial.reduce((acc, pago) => {
      if (pago.estado === 'anulado') return acc;
      const pagoDate = new Date(pago.fecha_pago);
      if (pagoDate.getMonth() === mesActualNumber && pagoDate.getFullYear() === anioActualNumber) {
        return acc + (pago.monto || 0);
      }
      return acc;
    }, 0);
  }, [pagosHistorial, mesActualNumber, anioActualNumber]);

  const historialOrdenado = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return [...pagosHistorial]
      .filter((p) => !q || (p.alumnoNombre || '').toLowerCase().includes(q))
      .sort((a, b) => new Date(b.fecha_pago) - new Date(a.fecha_pago));
  }, [pagosHistorial, searchTerm]);

  // Filtrado final
  const alumnosFiltrados = alumnosProcesados.filter(a => {
    const matchesSearch = a.nombre.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesStatus = filterStatus === 'todos' || a.estado_pago === filterStatus || (filterStatus === 'con_notas' && a.observaciones_pago && a.observaciones_pago.trim() !== '');
    return matchesSearch && matchesStatus;
  });

  const handlePagarClick = (alumno) => {
    setAlumnoSeleccionado(alumno);
    setIsPagoModalOpen(true);
  };

  const handleAbrirAjuste = (alumno) => {
    setAlumnoAjuste(alumno);
    setAjusteVencimiento(alumno.vencimiento_pago || '');
    setAjusteClases(typeof alumno.clases_restantes === 'number' ? alumno.clases_restantes : 0);
    setIsAjusteModalOpen(true);
  };

  const handleGuardarAjuste = async () => {
    if (!alumnoAjuste) return;
    setIsProcessing(true);
    try {
      const res = await ajustarAbonoAlumno(db, estudioId, alumnoAjuste.id, {
        vencimiento_pago: ajusteVencimiento,
        clases_restantes: parseInt(ajusteClases, 10)
      });
      if (res.success) {
        toast.success(`Abono de ${alumnoAjuste.nombre} actualizado.`);
        setIsAjusteModalOpen(false);
        setAlumnoAjuste(null);
      } else {
        toast.error('Error al ajustar abono: ' + res.error);
      }
    } finally {
      setIsProcessing(false);
    }
  };

  const handleAnularPago = async (pago) => {
    const ok = await confirmDialog({
      title: 'Anular pago',
      message: `¿Anular el pago de $${(pago.monto || 0).toLocaleString('es-AR')} de ${pago.alumnoNombre || 'este alumno'}?\nSe descontará del total del mes y se revertirá su vencimiento si corresponde al ciclo vigente.`,
      confirmText: 'Sí, anular pago',
      variant: 'danger'
    });
    if (!ok) return;

    setIsProcessing(true);
    try {
      const res = await anularPagoAlumno(db, estudioId, pago.id, 'Anulado por SuperAdmin');
      if (res.success) {
        toast.success('Pago anulado y abono revertido.');
      } else {
        toast.error('No se pudo anular el pago: ' + res.error);
      }
    } finally {
      setIsProcessing(false);
    }
  };

  const handleAbrirNota = (alumno) => {
    setAlumnoNota(alumno);
    setTextoNota(alumno.observaciones_pago || '');
    setIsNotaModalOpen(true);
  };

  const handleGuardarNota = async () => {
    if (alumnoNota) {
      setIsProcessing(true);
      try {
        const res = await actualizarNotaPagoAlumno(db, estudioId, alumnoNota.id, textoNota);
        if (res.success) {
          toast.success('Nota guardada.');
          setIsNotaModalOpen(false);
          setAlumnoNota(null);
        } else {
          toast.error("Hubo un error al guardar la nota: " + res.error);
        }
      } catch (error) {
        console.error("Error guardando nota:", error);
        toast.error("Hubo un error al guardar la nota.");
      } finally {
        setIsProcessing(false);
      }
    }
  };

  const handleConfirmarPago = async () => {
    if (alumnoSeleccionado) {
      setIsProcessing(true);
      const montoAcobrar = (alumnoSeleccionado.plan === 4) ? precios.plan_4_clases : (alumnoSeleccionado.plan === 12) ? precios.plan_12_clases : precios.plan_8_clases;
      const res = await registrarPagoAlumno(db, estudioId, alumnoSeleccionado.id, montoAcobrar, "SuperAdmin");
      setIsProcessing(false);
      if (res.success) {
        toast.success(`Pago de ${alumnoSeleccionado.nombre} registrado.`);
        setIsPagoModalOpen(false);
        setAlumnoSeleccionado(null);
      } else {
        toast.error("Error al registrar pago: " + res.error);
      }
    }
  };

  const handleGuardarConfig = async () => {
    setIsProcessing(true);
    const res = await actualizarPrecios(db, estudioId, {
      plan_4_clases: parseInt(nuevoPrecio4),
      plan_8_clases: parseInt(nuevoPrecio8),
      plan_12_clases: parseInt(nuevoPrecio12)
    });
    setIsProcessing(false);
    if (res.success) {
      toast.success('Precios actualizados.');
      setIsConfigModalOpen(false);
    } else {
      toast.error("Error al guardar precios: " + res.error);
    }
  };

  const getStatusColor = (status) => {
    switch (status) {
      case 'pagado': return 'bg-green-100 text-green-700';
      case 'pendiente': return 'bg-yellow-100 text-yellow-700';
      case 'vencido': return 'bg-red-100 text-red-700';
      default: return 'bg-gray-100 text-gray-700';
    }
  };

  return (
    <div className="bg-gray-50 min-h-screen pb-24 font-sans">
      
      {/* Header */}
      <header className="px-5 pt-8 pb-6 bg-white shadow-[0_4px_20px_-10px_rgba(0,0,0,0.05)] sticky top-0 z-10 flex items-center justify-between">
        <div className="flex items-center">
          <div className="bg-primary-pagos bg-opacity-10 p-3 rounded-full text-primary-pagos mr-4">
            <DollarSign size={24} />
          </div>
          <div>
            <h1 className="text-2xl font-black text-gray-800">Panel de Pagos</h1>
            <p className="text-sm font-semibold text-gray-500 mt-1">{estudioActual?.nombre || 'Gestión financiera'}</p>
          </div>
        </div>
        <div className="flex space-x-2">
          <button 
            onClick={() => {
              setNuevoPrecio4(precios?.plan_4_clases || 0);
              setNuevoPrecio8(precios?.plan_8_clases || 0);
              setNuevoPrecio12(precios?.plan_12_clases || 0);
              setIsConfigModalOpen(true);
            }}
            className="p-2 bg-gray-100 rounded-full text-gray-600 active:scale-95 transition-transform"
          >
            <Settings size={24} />
          </button>
        </div>
      </header>

      <div className="px-5 mt-6 space-y-6">
        
        {/* Dashboard Resumen */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-white p-5 rounded-2xl shadow-sm border border-gray-100 flex items-center">
            <div className="bg-green-50 p-3 rounded-full text-green-600 mr-4">
              <DollarSign size={28} />
            </div>
            <div>
              <p className="text-xs font-bold text-gray-500 uppercase tracking-wider">Total Mes Actual</p>
              <h2 className="text-2xl font-black text-gray-800">${totalCobrado.toLocaleString('es-AR')}</h2>
            </div>
          </div>

          <div className="bg-white p-5 rounded-2xl shadow-sm border border-gray-100 flex items-center">
            <div className="bg-yellow-50 p-3 rounded-full text-yellow-600 mr-4">
              <AlertTriangle size={28} />
            </div>
            <div>
              <p className="text-xs font-bold text-gray-500 uppercase tracking-wider">Pendientes (Próximos a vencer)</p>
              <h2 className="text-2xl font-black text-gray-800">{pendientesCount} alumnos</h2>
            </div>
          </div>

          <div className="bg-white p-5 rounded-2xl shadow-sm border border-gray-100 flex items-center">
            <div className="bg-red-50 p-3 rounded-full text-red-600 mr-4">
              <XCircle size={28} />
            </div>
            <div>
              <p className="text-xs font-bold text-gray-500 uppercase tracking-wider">Vencidos</p>
              <h2 className="text-2xl font-black text-gray-800">{vencidosCount} alumnos</h2>
            </div>
          </div>
        </section>

        {/* Tabs Vista + Buscador y Filtros */}
        <section className="bg-white p-4 rounded-2xl shadow-sm border border-gray-100 space-y-4">
          <div className="flex bg-gray-100 p-1 rounded-xl">
            <button
              type="button"
              onClick={() => setVistaActiva('alumnos')}
              className={`flex-1 py-2 text-sm font-bold rounded-lg transition-colors flex items-center justify-center gap-1.5 ${
                vistaActiva === 'alumnos' ? 'bg-white text-gray-800 shadow-sm' : 'text-gray-500'
              }`}
            >
              <Users size={16} />
              Alumnos ({alumnosProcesados.length})
            </button>
            <button
              type="button"
              onClick={() => setVistaActiva('historial')}
              className={`flex-1 py-2 text-sm font-bold rounded-lg transition-colors flex items-center justify-center gap-1.5 ${
                vistaActiva === 'historial' ? 'bg-white text-gray-800 shadow-sm' : 'text-gray-500'
              }`}
            >
              <History size={16} />
              Historial de Pagos ({pagosHistorial.length})
            </button>
          </div>

          <div className="flex flex-col md:flex-row gap-4">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-3 text-gray-400" size={20} />
              <input 
                type="text" 
                placeholder="Buscar alumno..." 
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-10 pr-4 py-3 bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary-pagos"
              />
            </div>
            {vistaActiva === 'alumnos' && (
              <div className="relative md:w-64">
                <Filter className="absolute left-3 top-3 text-gray-400" size={20} />
                <select 
                  value={filterStatus}
                  onChange={(e) => setFilterStatus(e.target.value)}
                  className="w-full pl-10 pr-4 py-3 bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary-pagos appearance-none font-semibold text-gray-700"
                >
                  <option value="todos">Todos los estados</option>
                  <option value="pagado">Pagado</option>
                  <option value="pendiente">Pendiente</option>
                  <option value="vencido">Vencido</option>
                  <option value="con_notas">Con Notas</option>
                </select>
              </div>
            )}
          </div>
        </section>

        {/* Tabla de Gestión o Historial */}
        {vistaActiva === 'alumnos' ? (
          <section className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse whitespace-nowrap">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-100">
                    <th className="p-4 text-xs font-bold text-gray-500 uppercase tracking-wider">Alumno</th>
                    <th className="p-4 text-xs font-bold text-gray-500 uppercase tracking-wider">Plan / Saldo</th>
                    <th className="p-4 text-xs font-bold text-gray-500 uppercase tracking-wider">Vencimiento</th>
                    <th className="p-4 text-xs font-bold text-gray-500 uppercase tracking-wider">Estado</th>
                    <th className="p-4 text-xs font-bold text-gray-500 uppercase tracking-wider text-right">Acción</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {alumnosFiltrados.length === 0 ? (
                    <tr>
                      <td colSpan="5" className="p-12 text-center">
                        <Users className="mx-auto text-gray-300 mb-3" size={40} />
                        <p className="font-bold text-gray-600">No hay alumnos registrados</p>
                        <p className="text-sm text-gray-400 mt-1">Todavía no hay alumnos cargados en el sistema o no coinciden con la búsqueda.</p>
                      </td>
                    </tr>
                  ) : (
                    alumnosFiltrados.map((alumno) => (
                      <tr key={alumno.id} className="hover:bg-gray-50 transition-colors">
                        <td className="p-4 font-bold text-gray-800">{alumno.nombre}</td>
                        <td className="p-4 text-sm text-gray-600 font-semibold">
                          <span>{alumno.plan || 8} clases</span>
                          <span className="block text-xs text-gray-400 font-medium">
                            {typeof alumno.clases_restantes === 'number' ? alumno.clases_restantes : 0} disp.
                          </span>
                        </td>
                        <td className="p-4 text-sm font-semibold text-gray-700">{alumno.vencimiento_pago || 'No registrado'}</td>
                        <td className="p-4">
                          <span className={`px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider ${getStatusColor(alumno.estado_pago)}`}>
                            {alumno.estado_pago}
                          </span>
                        </td>
                        <td className="p-4 text-right">
                          <div className="flex items-center justify-end space-x-2">
                            <button
                              onClick={() => handleAbrirAjuste(alumno)}
                              title="Ajustar vencimiento y clases manualmente"
                              className="p-2 rounded-lg bg-blue-50 text-[#3B4ED8] hover:bg-blue-100 transition-colors"
                            >
                              <SlidersHorizontal size={16} />
                            </button>

                            <button
                              onClick={() => handleAbrirNota(alumno)}
                              title={alumno.observaciones_pago ? "Ver Nota" : "Añadir Nota"}
                              className={`p-2 rounded-lg transition-colors relative ${alumno.observaciones_pago ? 'bg-amber-100 text-amber-700 hover:bg-amber-200' : 'bg-gray-100 text-gray-500 hover:bg-gray-200'}`}
                            >
                              <Edit3 size={16} />
                              {alumno.observaciones_pago && (
                                <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-red-500 rounded-full border-2 border-white"></span>
                              )}
                            </button>
                            
                            {(alumno.estado_pago === 'pendiente' || alumno.estado_pago === 'vencido') ? (
                              <button 
                                onClick={() => handlePagarClick(alumno)}
                                className="bg-primary-pagos text-white px-4 py-2 rounded-lg text-xs font-bold shadow-sm active:scale-95 transition-transform"
                              >
                                Registrar Pago
                              </button>
                            ) : (
                              <span className="text-gray-400 font-semibold text-xs flex items-center h-8">
                                <CheckCircle size={14} className="mr-1" /> Al día
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        ) : (
          <section className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse whitespace-nowrap">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-100">
                    <th className="p-4 text-xs font-bold text-gray-500 uppercase tracking-wider">Alumno</th>
                    <th className="p-4 text-xs font-bold text-gray-500 uppercase tracking-wider">Fecha</th>
                    <th className="p-4 text-xs font-bold text-gray-500 uppercase tracking-wider">Monto</th>
                    <th className="p-4 text-xs font-bold text-gray-500 uppercase tracking-wider">Venc. Otorgado</th>
                    <th className="p-4 text-xs font-bold text-gray-500 uppercase tracking-wider text-right">Acción</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {historialOrdenado.length === 0 ? (
                    <tr>
                      <td colSpan="5" className="p-12 text-center">
                        <History className="mx-auto text-gray-300 mb-3" size={40} />
                        <p className="font-bold text-gray-600">Sin pagos registrados</p>
                        <p className="text-sm text-gray-400 mt-1">Acá verás el historial completo de cobros del estudio.</p>
                      </td>
                    </tr>
                  ) : (
                    historialOrdenado.map((pago) => {
                      const anulado = pago.estado === 'anulado';
                      return (
                        <tr key={pago.id} className={`${anulado ? 'bg-gray-50 opacity-60' : 'hover:bg-gray-50'} transition-colors`}>
                          <td className="p-4 font-bold text-gray-800">
                            <span className={anulado ? 'line-through text-gray-500' : ''}>{pago.alumnoNombre || 'Alumno'}</span>
                          </td>
                          <td className="p-4 text-xs text-gray-500 font-medium">
                            {pago.fecha_pago ? new Date(pago.fecha_pago).toLocaleString('es-AR') : '-'}
                          </td>
                          <td className="p-4 font-bold text-sm">
                            <span className={anulado ? 'line-through text-gray-400' : 'text-green-700'}>
                              ${(pago.monto || 0).toLocaleString('es-AR')}
                            </span>
                          </td>
                          <td className="p-4 text-sm font-semibold text-gray-600">
                            {pago.vencimiento_otorgado || '-'}
                          </td>
                          <td className="p-4 text-right">
                            {anulado ? (
                              <span className="px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider bg-red-50 text-red-600">
                                Anulado
                              </span>
                            ) : (
                              <button
                                onClick={() => handleAnularPago(pago)}
                                disabled={isProcessing}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-50 hover:bg-red-100 text-red-600 text-xs font-bold transition-colors disabled:opacity-50"
                              >
                                <RotateCcw size={14} />
                                Anular
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}

      </div>

      {/* Modal de Pago */}
      <Modal 
        isOpen={isPagoModalOpen} 
        onClose={() => setIsPagoModalOpen(false)}
        title="Registrar Pago"
      >
        {alumnoSeleccionado && (
          <div className="py-2 space-y-5">
            <div className="bg-gray-50 p-4 rounded-xl border border-gray-200">
              <p className="text-sm text-gray-500 mb-1">Alumno</p>
              <p className="font-bold text-lg text-gray-800">{alumnoSeleccionado.nombre}</p>
            </div>

            <div className="bg-gray-50 p-4 rounded-xl border border-gray-200 flex justify-between items-center">
              <div>
                <p className="text-sm text-gray-500 mb-1">Plan</p>
                <p className="font-bold text-gray-800">{alumnoSeleccionado.plan || 8} Clases</p>
              </div>
              <div className="text-right">
                <p className="text-sm text-gray-500 mb-1">Monto a cobrar</p>
                <p className="font-black text-2xl text-primary-pagos">
                  ${(alumnoSeleccionado.plan === 4 ? precios?.plan_4_clases : alumnoSeleccionado.plan === 12 ? precios?.plan_12_clases : precios?.plan_8_clases)?.toLocaleString('es-AR')}
                </p>
              </div>
            </div>

            <div className="bg-blue-50 p-4 rounded-xl border border-blue-100 flex items-start">
              <CheckCircle className="text-blue-500 mt-0.5 mr-3 flex-shrink-0" size={20} />
              <p className="text-sm text-blue-800 font-medium">
                Al confirmar, el sistema sumará <span className="font-bold">30 días</span> al vencimiento del alumno y reiniciará sus clases disponibles.
              </p>
            </div>

            <div className="pt-4 flex gap-3">
              <button 
                onClick={() => setIsPagoModalOpen(false)}
                className="flex-1 py-3 text-gray-600 font-bold rounded-xl bg-gray-100 hover:bg-gray-200 transition-colors"
                disabled={isProcessing}
              >
                Cancelar
              </button>
              <button 
                onClick={handleConfirmarPago}
                className="flex-1 py-3 bg-primary-pagos text-white font-bold rounded-xl hover:bg-opacity-90 transition-colors"
                disabled={isProcessing}
              >
                {isProcessing ? 'Procesando...' : 'Confirmar Pago'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Modal de Configuración */}
      <Modal 
        isOpen={isConfigModalOpen} 
        onClose={() => setIsConfigModalOpen(false)}
        title="Configuración de Precios"
      >
        <div className="py-2 space-y-5">
          <div>
            <label className="block text-sm font-bold text-gray-700 mb-1">Precio Plan 4 Clases (1x sem)</label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                <DollarSign className="h-5 w-5 text-gray-400" />
              </div>
              <input
                type="number"
                value={nuevoPrecio4}
                onChange={(e) => setNuevoPrecio4(e.target.value)}
                className="w-full pl-10 pr-4 py-3 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-primary-pagos outline-none"
              />
            </div>
          </div>
          <div>
            <label className="block text-sm font-bold text-gray-700 mb-1">Precio Plan 8 Clases (2x sem)</label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                <DollarSign className="h-5 w-5 text-gray-400" />
              </div>
              <input
                type="number"
                value={nuevoPrecio8}
                onChange={(e) => setNuevoPrecio8(e.target.value)}
                className="w-full pl-10 pr-4 py-3 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-primary-pagos outline-none"
              />
            </div>
          </div>
          <div>
            <label className="block text-sm font-bold text-gray-700 mb-1">Precio Plan 12 Clases (3x sem)</label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                <DollarSign className="h-5 w-5 text-gray-400" />
              </div>
              <input
                type="number"
                value={nuevoPrecio12}
                onChange={(e) => setNuevoPrecio12(e.target.value)}
                className="w-full pl-10 pr-4 py-3 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-primary-pagos outline-none"
              />
            </div>
          </div>
          <div className="pt-4">
            <button 
              onClick={handleGuardarConfig}
              className="w-full py-3 bg-primary-pagos text-white font-bold rounded-xl hover:bg-opacity-90 transition-colors"
              disabled={isProcessing}
            >
              {isProcessing ? 'Guardando...' : 'Guardar Precios'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Modal de Notas */}
      <Modal
        isOpen={isNotaModalOpen}
        onClose={() => setIsNotaModalOpen(false)}
        title={alumnoNota ? `Nota: ${alumnoNota.nombre}` : 'Nota del Alumno'}
      >
        <div className="space-y-4 py-2">
          <div>
            <label className="block text-sm font-bold text-gray-700 mb-2">Observaciones</label>
            <textarea
              value={textoNota}
              onChange={(e) => setTextoNota(e.target.value)}
              placeholder="Ej. Viene a pagar el día 10..."
              rows={4}
              className="w-full p-4 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-primary-pagos outline-none resize-none font-medium text-gray-700"
            />
          </div>
          <div className="pt-4 flex space-x-3">
            <button 
              onClick={() => { setTextoNota(''); }}
              className="flex-1 py-3 bg-red-50 text-red-600 font-bold rounded-xl hover:bg-red-100 transition-colors"
            >
              Borrar Nota
            </button>
            <button 
              onClick={handleGuardarNota}
              className="flex-1 py-3 bg-primary-pagos text-white font-bold rounded-xl hover:bg-opacity-90 transition-colors"
              disabled={isProcessing}
            >
              {isProcessing ? 'Guardando...' : 'Guardar Nota'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Modal de Ajuste Manual de Abono */}
      <Modal
        isOpen={isAjusteModalOpen}
        onClose={() => setIsAjusteModalOpen(false)}
        title={alumnoAjuste ? `Ajustar Abono: ${alumnoAjuste.nombre}` : 'Ajustar Abono'}
      >
        {alumnoAjuste && (
          <div className="space-y-4 py-2">
            <p className="text-xs text-gray-500 bg-blue-50 border border-blue-100 rounded-xl p-3 font-medium">
              Usá este ajuste para cargar alumnos que ya pagaron antes de usar LOTO o corregir vencimientos y clases disponibles sin generar un cobro nuevo.
            </p>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider">
                  Fecha de Vencimiento
                </label>
                {ajusteVencimiento && (
                  <button
                    type="button"
                    onClick={() => setAjusteVencimiento('')}
                    className="text-xs font-bold text-red-500 hover:underline"
                  >
                    Quitar fecha
                  </button>
                )}
              </div>
              <input
                type="date"
                value={ajusteVencimiento}
                onChange={(e) => setAjusteVencimiento(e.target.value)}
                className="w-full px-4 py-3 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-primary-pagos outline-none font-semibold text-gray-700"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-1.5">
                Clases Disponibles
              </label>
              <input
                type="number"
                min={0}
                max={60}
                value={ajusteClases}
                onChange={(e) => setAjusteClases(e.target.value)}
                className="w-full px-4 py-3 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-primary-pagos outline-none font-semibold text-gray-700"
              />
              <p className="text-[11px] text-gray-400 mt-1">
                Plan actual del alumno: {alumnoAjuste.plan || 8} clases/mes.
              </p>
            </div>

            <div className="pt-3 flex gap-3">
              <button
                type="button"
                onClick={() => setIsAjusteModalOpen(false)}
                disabled={isProcessing}
                className="flex-1 py-3 bg-gray-100 text-gray-600 font-bold rounded-xl hover:bg-gray-200 transition-colors"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleGuardarAjuste}
                disabled={isProcessing}
                className="flex-1 py-3 bg-[#3B4ED8] text-white font-bold rounded-xl hover:bg-[#24338F] transition-colors disabled:opacity-60"
              >
                {isProcessing ? 'Guardando...' : 'Guardar Ajuste'}
              </button>
            </div>
          </div>
        )}
      </Modal>

    </div>
  );
}
