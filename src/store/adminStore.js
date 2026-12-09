import { create } from 'zustand';
import { db } from '../config/firebase';
import { collection, onSnapshot, doc } from 'firebase/firestore';
import { DEFAULT_PRECIOS, isValidEstudioId } from '../services/estudioService';

export const useAdminStore = create((set) => ({
  estudioId: null,
  usuarios: [],
  usuariosInactivos: [],
  preRegistros: [],
  preRegistrosInactivos: [],
  pagosHistorial: [],
  precios: { ...DEFAULT_PRECIOS },
  isLoading: true,
  unsubscribeUsuarios: null,
  unsubscribePreRegistros: null,
  unsubscribePagos: null,
  unsubscribeEstudio: null,

  initializeAdminListeners: (estudioId, role = 'superadmin') => {
    set((state) => {
      if (state.unsubscribeUsuarios) state.unsubscribeUsuarios();
      if (state.unsubscribePreRegistros) state.unsubscribePreRegistros();
      if (state.unsubscribePagos) state.unsubscribePagos();
      if (state.unsubscribeEstudio) state.unsubscribeEstudio();
      return {
        estudioId: null,
        usuarios: [],
        usuariosInactivos: [],
        preRegistros: [],
        preRegistrosInactivos: [],
        pagosHistorial: [],
        unsubscribeUsuarios: null,
        unsubscribePreRegistros: null,
        unsubscribePagos: null,
        unsubscribeEstudio: null,
        isLoading: true
      };
    });

    if (!isValidEstudioId(estudioId)) {
      set({ isLoading: false });
      return;
    }

    const unsubUsuarios = onSnapshot(
      collection(db, 'estudios', estudioId, 'usuarios'),
      (snapshot) => {
        const allUsers = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
        const usersList = allUsers.filter((u) => u.estado !== 'inactivo');
        const inactiveUsersList = allUsers.filter((u) => u.estado === 'inactivo');

        set({ usuarios: usersList, usuariosInactivos: inactiveUsersList, isLoading: false });
      },
      (error) => {
        console.error(`Error fetching usuarios (${estudioId}):`, error);
        set({ isLoading: false });
      }
    );

    const unsubPreRegistros = onSnapshot(
      collection(db, 'estudios', estudioId, 'pre_registros'),
      (snapshot) => {
        const allPre = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
        const preList = allPre.filter((u) => u.estado !== 'inactivo');
        const inactivePreList = allPre.filter((u) => u.estado === 'inactivo');
        set({ preRegistros: preList, preRegistrosInactivos: inactivePreList });
      },
      (error) => {
        console.error(`Error fetching pre_registros (${estudioId}):`, error);
      }
    );

    // Solo superadmin tiene permiso de lectura sobre pagos_historial en firestore.rules (BUG-052)
    let unsubPagos = null;
    if (role === 'superadmin') {
      unsubPagos = onSnapshot(
        collection(db, 'estudios', estudioId, 'pagos_historial'),
        (snapshot) => {
          const pagos = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
          set({ pagosHistorial: pagos });
        },
        (error) => {
          console.error(`Error fetching pagos_historial (${estudioId}):`, error);
        }
      );
    } else {
      set({ pagosHistorial: [] });
    }

    // Los precios viven en estudios/{estudioId}.precios
    const unsubEstudio = onSnapshot(
      doc(db, 'estudios', estudioId),
      (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data();
          if (data.precios && typeof data.precios === 'object') {
            set({ precios: { ...DEFAULT_PRECIOS, ...data.precios } });
          }
        }
      },
      (error) => {
        console.error(`Error fetching precios del estudio (${estudioId}):`, error);
      }
    );

    set({
      estudioId,
      unsubscribeUsuarios: unsubUsuarios,
      unsubscribePreRegistros: unsubPreRegistros,
      unsubscribePagos: unsubPagos,
      unsubscribeEstudio: unsubEstudio
    });
  },

  cleanup: () => {
    set((state) => {
      if (state.unsubscribeUsuarios) state.unsubscribeUsuarios();
      if (state.unsubscribePreRegistros) state.unsubscribePreRegistros();
      if (state.unsubscribePagos) state.unsubscribePagos();
      if (state.unsubscribeEstudio) state.unsubscribeEstudio();
      return {
        estudioId: null,
        usuarios: [],
        usuariosInactivos: [],
        preRegistros: [],
        preRegistrosInactivos: [],
        pagosHistorial: [],
        precios: { ...DEFAULT_PRECIOS },
        isLoading: false,
        unsubscribeUsuarios: null,
        unsubscribePreRegistros: null,
        unsubscribePagos: null,
        unsubscribeEstudio: null
      };
    });
  }
}));
