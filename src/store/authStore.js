import { create } from 'zustand';
import { auth, db } from '../config/firebase';
import { onAuthStateChanged } from 'firebase/auth';
import { doc, onSnapshot } from 'firebase/firestore';
import {
  loginWithGoogle,
  logout as logoutFirebase,
  loginWithEmail as loginEmailService,
  registerWithEmail as registerEmailService,
  resetPassword as resetPasswordService,
  resolverIdentidadUsuario,
  cargarPerfilEstudio
} from '../services/authService';
import { suscribirEstudio, isValidEstudioId } from '../services/estudioService';
import {
  requestPushNotificationPermission,
  limpiarPushTokenUsuario,
  suscribirPushPrimerPlano
} from '../services/notificacionesService';
import { useAdminStore } from './adminStore';
import { toast } from './uiStore';

const INITIAL_UNAUTHENTICATED_STATE = {
  user: null,
  userData: null,
  estudioId: null,
  estudioActual: null,
  isAuthenticated: false,
  role: null,
  isInitializing: false
};

export const useAuthStore = create((set, get) => ({
  user: null, // null | { uid, nombre, email, role, estudioId }
  isAuthenticated: false,
  role: null, // 'platform_owner' | 'superadmin' | 'admin' | 'alumno'
  estudioId: null, // null para platform_owner
  estudioActual: null, // { id, nombre, slug, activo, alias_bancario, datos_pago_extra, max_camillas, horarios_por_dia, precios, whatsapp_habilitado }
  userData: null, // Real-time user document data
  isInitializing: true,
  unsubscribeSnapshot: null,
  unsubscribeEstudio: null,
  unsubscribePushMessage: null,

  _clearListeners: () => {
    const { unsubscribeSnapshot, unsubscribeEstudio, unsubscribePushMessage } = get();
    if (unsubscribeSnapshot) unsubscribeSnapshot();
    if (unsubscribeEstudio) unsubscribeEstudio();
    if (unsubscribePushMessage) unsubscribePushMessage();
    set({ unsubscribeSnapshot: null, unsubscribeEstudio: null, unsubscribePushMessage: null });
  },

  _attachSessionListeners: (uid, estudioId, role, initialData = null, initialEstudio = null) => {
    get()._clearListeners();

    if (role === 'platform_owner' || !isValidEstudioId(estudioId)) {
      return;
    }

    const userRef = doc(db, 'estudios', estudioId, 'usuarios', uid);
    const unsubscribeUser = onSnapshot(
      userRef,
      (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data();
          if (data.estado === 'inactivo') {
            toast.warning('Tu cuenta ha sido dada de baja o archivada. Serás desconectado.');
            useAuthStore.getState().logout();
            return;
          }
          set({ userData: data });
        }
      },
      (error) => {
        console.error('Error escuchando usuario en tiempo real:', error);
        if (error?.code === 'permission-denied' && useAuthStore.getState().isAuthenticated) {
          toast.warning('Tu cuenta fue desactivada o el estudio fue pausado. Serás desconectado.');
          useAuthStore.getState().logout();
        }
      }
    );

    const unsubscribeEstudio = suscribirEstudio(
      db,
      estudioId,
      (estudioData) => {
        if (!estudioData || estudioData.activo === false) {
          toast.warning('El estudio ha sido pausado temporalmente. Serás desconectado.');
          useAuthStore.getState().logout();
          return;
        }
        set({ estudioActual: estudioData });
      },
      (error) => {
        console.error('Error escuchando configuración del estudio:', error);
        if (error?.code === 'permission-denied' && useAuthStore.getState().isAuthenticated) {
          toast.warning('El estudio ha sido pausado temporalmente o tu cuenta fue desactivada. Serás desconectado.');
          useAuthStore.getState().logout();
        }
      }
    );

    set((state) => ({
      userData: initialData ?? state.userData,
      estudioActual: initialEstudio ?? state.estudioActual,
      unsubscribeSnapshot: unsubscribeUser,
      unsubscribeEstudio
    }));

    if (role === 'admin' || role === 'superadmin') {
      useAdminStore.getState().initializeAdminListeners(estudioId, role);
    }

    if (role === 'superadmin' || role === 'admin' || role === 'alumno') {
      requestPushNotificationPermission(db, estudioId, uid);
      const unsubPush = suscribirPushPrimerPlano(({ title, body }) => {
        toast.info(body || title, body ? title : '');
      });
      set({ unsubscribePushMessage: unsubPush });
    }
  },

  initializeAuth: () => {
    return onAuthStateChanged(auth, async (firebaseUser) => {
      get()._clearListeners();

      if (!firebaseUser) {
        useAdminStore.getState().cleanup();
        set(INITIAL_UNAUTHENTICATED_STATE);
        return;
      }

      try {
        const identidad = await resolverIdentidadUsuario(db, firebaseUser);

        // Caso 1: Dueño de la plataforma SaaS (platform_owner)
        if (identidad.isPlatformOwner) {
          useAdminStore.getState().cleanup();
          const nombreOwner =
            identidad.directoryData?.nombre ||
            firebaseUser.displayName ||
            firebaseUser.email?.split('@')[0] ||
            'Owner';

          set({
            user: {
              uid: firebaseUser.uid,
              nombre: nombreOwner,
              email: firebaseUser.email,
              role: 'platform_owner',
              estudioId: null
            },
            userData: identidad.directoryData || { nombre: nombreOwner, email: firebaseUser.email, rol: 'platform_owner' },
            estudioId: null,
            estudioActual: null,
            isAuthenticated: true,
            role: 'platform_owner',
            isInitializing: false
          });
          return;
        }

        // Caso 2: Usuario de un estudio (superadmin | admin | alumno)
        if (!identidad.estudioId) {
          useAdminStore.getState().cleanup();
          set(INITIAL_UNAUTHENTICATED_STATE);
          return;
        }

        const perfil = await cargarPerfilEstudio(db, firebaseUser.uid, identidad.estudioId);

        if (!perfil.valid) {
          if (
            perfil.reason === 'user-inactive' ||
            perfil.reason === 'studio-inactive' ||
            perfil.reason === 'access-revoked'
          ) {
            await logoutFirebase();
          }
          useAdminStore.getState().cleanup();
          set(INITIAL_UNAUTHENTICATED_STATE);
          return;
        }

        const role = perfil.userData.rol || 'alumno';

        set({
          user: {
            uid: firebaseUser.uid,
            nombre: perfil.userData.nombre || firebaseUser.displayName,
            email: firebaseUser.email,
            role,
            estudioId: identidad.estudioId
          },
          userData: perfil.userData,
          estudioId: identidad.estudioId,
          estudioActual: perfil.estudioActual,
          isAuthenticated: true,
          role,
          isInitializing: false
        });

        get()._attachSessionListeners(
          firebaseUser.uid,
          identidad.estudioId,
          role,
          perfil.userData,
          perfil.estudioActual
        );
      } catch (error) {
        console.error('Error validando sesión multi-estudio en Firestore:', error);
        if (error?.code === 'permission-denied') {
          try {
            await logoutFirebase();
          } catch {
            // Ignorar error secundario al cerrar sesión
          }
        }
        useAdminStore.getState().cleanup();
        set(INITIAL_UNAUTHENTICATED_STATE);
      }
    });
  },

  login: async (options = {}) => {
    const userInfo = await loginWithGoogle(options);
    set({
      user: userInfo,
      isAuthenticated: true,
      role: userInfo.role,
      estudioId: userInfo.estudioId || null
    });
    if (userInfo?.role !== 'platform_owner' && !get().unsubscribeSnapshot && userInfo?.uid && userInfo?.estudioId) {
      const perfil = await cargarPerfilEstudio(db, userInfo.uid, userInfo.estudioId);
      if (perfil.valid) {
        get()._attachSessionListeners(
          userInfo.uid,
          userInfo.estudioId,
          userInfo.role,
          perfil.userData,
          perfil.estudioActual
        );
      }
    }
  },

  loginWithEmail: async (email, password, rememberMe, options = {}) => {
    const userInfo = await loginEmailService(email, password, rememberMe, options);
    set({
      user: userInfo,
      isAuthenticated: true,
      role: userInfo.role,
      estudioId: userInfo.estudioId || null
    });
    if (userInfo?.role !== 'platform_owner' && !get().unsubscribeSnapshot && userInfo?.uid && userInfo?.estudioId) {
      const perfil = await cargarPerfilEstudio(db, userInfo.uid, userInfo.estudioId);
      if (perfil.valid) {
        get()._attachSessionListeners(
          userInfo.uid,
          userInfo.estudioId,
          userInfo.role,
          perfil.userData,
          perfil.estudioActual
        );
      }
    }
  },

  registerWithEmail: async (email, password, nombre, options = {}) => {
    const userInfo = await registerEmailService(email, password, nombre, options);
    set({
      user: userInfo,
      isAuthenticated: true,
      role: userInfo.role,
      estudioId: userInfo.estudioId || null
    });
    if (userInfo?.role !== 'platform_owner' && !get().unsubscribeSnapshot && userInfo?.uid && userInfo?.estudioId) {
      const perfil = await cargarPerfilEstudio(db, userInfo.uid, userInfo.estudioId);
      if (perfil.valid) {
        get()._attachSessionListeners(
          userInfo.uid,
          userInfo.estudioId,
          userInfo.role,
          perfil.userData,
          perfil.estudioActual
        );
      }
    }
  },

  logout: async () => {
    const { user, estudioId, role } = get();
    get()._clearListeners();
    useAdminStore.getState().cleanup();
    set(INITIAL_UNAUTHENTICATED_STATE);
    if (role && role !== 'platform_owner' && estudioId && user?.uid) {
      await limpiarPushTokenUsuario(db, estudioId, user.uid);
    }
    await logoutFirebase();
  },

  sendPasswordReset: async (email) => {
    return resetPasswordService(email);
  }
}));
