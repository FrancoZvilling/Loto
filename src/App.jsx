import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { useEffect } from 'react';
import { useAuthStore } from './store/authStore';

// Layout Components
import BottomNavigation from './components/layout/BottomNavigation';
import UIProvider from './components/common/UIProvider';

// Auth Pages
import Login from './pages/auth/Login';

// Platform Owner Pages
import PanelEstudios from './pages/owner/PanelEstudios';

// Alumno Pages
import DashboardAlumno from './pages/alumno/DashboardAlumno';
import TurnosAlumno from './pages/alumno/TurnosAlumno';
import PagosAlumno from './pages/alumno/PagosAlumno';
import PWAInstallPrompt from './components/layout/PWAInstallPrompt';

// Admin Pages
import AsistenciasDiarias from './pages/admin/AsistenciasDiarias';
import CalendarioGlobal from './pages/admin/CalendarioGlobal';
import AltaAlumno from './pages/admin/AltaAlumno';
import ListaAlumnos from './pages/admin/ListaAlumnos';

// Super Admin Pages
import PanelPagos from './pages/superadmin/PanelPagos';
import GestionUsuarios from './pages/superadmin/GestionUsuarios';
import ConfiguracionEstudio from './pages/superadmin/ConfiguracionEstudio';

// Protected Route Wrapper
const ProtectedRoute = ({ children, allowedRoles }) => {
  const { isAuthenticated, role } = useAuthStore();

  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (allowedRoles && !allowedRoles.includes(role)) return <Navigate to="/" replace />;

  return children;
};

// Main Redirect Component
const MainRedirect = () => {
  const { isAuthenticated, role } = useAuthStore();

  if (!isAuthenticated) return <Navigate to="/login" replace />;

  if (role === 'platform_owner') return <Navigate to="/owner/estudios" replace />;
  if (role === 'alumno') return <Navigate to="/alumno/dashboard" replace />;
  if (role === 'admin') return <Navigate to="/admin/asistencias" replace />;
  if (role === 'superadmin') return <Navigate to="/admin/asistencias" replace />;

  return <Navigate to="/login" replace />;
};

function App() {
  const { isAuthenticated, isInitializing, initializeAuth, estudioActual, role } = useAuthStore();

  useEffect(() => {
    initializeAuth();
  }, [initializeAuth]);

  useEffect(() => {
    if (role === 'platform_owner') {
      document.title = 'Panel de Plataforma — LOTO';
    } else if (estudioActual?.nombre) {
      document.title = estudioActual.nombre;
    } else {
      document.title = 'LOTO';
    }
  }, [estudioActual?.nombre, role]);

  if (isInitializing) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-gray-50">
        <div className="w-12 h-12 border-4 border-gray-200 border-t-[#3B4ED8] rounded-full animate-spin mb-4"></div>
        <p className="text-gray-500 font-medium animate-pulse">Conectando...</p>
      </div>
    );
  }

  return (
    <Router>
      <UIProvider />
      <PWAInstallPrompt />
      <div className="min-h-screen bg-gray-50 pb-16">
        <Routes>
          {/* Public Routes */}
          <Route path="/login" element={<Login />} />
          <Route path="/registro/:slug" element={<Login />} />
          <Route path="/" element={<MainRedirect />} />

          {/* Platform Owner Routes */}
          <Route
            path="/owner/estudios"
            element={
              <ProtectedRoute allowedRoles={['platform_owner']}>
                <PanelEstudios />
              </ProtectedRoute>
            }
          />

          {/* Alumno Routes */}
          <Route
            path="/alumno/dashboard"
            element={
              <ProtectedRoute allowedRoles={['alumno']}>
                <DashboardAlumno />
              </ProtectedRoute>
            }
          />
          <Route
            path="/alumno/turnos"
            element={
              <ProtectedRoute allowedRoles={['alumno']}>
                <TurnosAlumno />
              </ProtectedRoute>
            }
          />
          <Route
            path="/alumno/pagos"
            element={
              <ProtectedRoute allowedRoles={['alumno']}>
                <PagosAlumno />
              </ProtectedRoute>
            }
          />

          {/* Admin Routes */}
          <Route
            path="/admin/asistencias"
            element={
              <ProtectedRoute allowedRoles={['admin', 'superadmin']}>
                <AsistenciasDiarias />
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/calendario"
            element={
              <ProtectedRoute allowedRoles={['admin', 'superadmin']}>
                <CalendarioGlobal />
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/alta-alumno"
            element={
              <ProtectedRoute allowedRoles={['admin', 'superadmin']}>
                <AltaAlumno />
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/alumnos"
            element={
              <ProtectedRoute allowedRoles={['admin', 'superadmin']}>
                <ListaAlumnos />
              </ProtectedRoute>
            }
          />

          {/* Super Admin Routes */}
          <Route
            path="/superadmin/pagos"
            element={
              <ProtectedRoute allowedRoles={['superadmin']}>
                <PanelPagos />
              </ProtectedRoute>
            }
          />
          <Route
            path="/superadmin/usuarios"
            element={
              <ProtectedRoute allowedRoles={['superadmin']}>
                <GestionUsuarios />
              </ProtectedRoute>
            }
          />
          <Route
            path="/superadmin/configuracion"
            element={
              <ProtectedRoute allowedRoles={['superadmin']}>
                <ConfiguracionEstudio />
              </ProtectedRoute>
            }
          />

          {/* Catch all */}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>

        {/* Render bottom navigation only if authenticated */}
        {isAuthenticated && <BottomNavigation />}
      </div>
    </Router>
  );
}

export default App;
