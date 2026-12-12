import { useState, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useAuthStore } from '../../store/authStore';
import { consultarEstudioPublicoPorSlug } from '../../services/estudioService';
import { Mail, Lock, Eye, EyeOff, User, AlertCircle } from 'lucide-react';

export default function Login() {
  const navigate = useNavigate();
  const { slug } = useParams();
  const { loginWithEmail, registerWithEmail, sendPasswordReset } = useAuthStore();

  const [estudioPublico, setEstudioPublico] = useState(null);
  const [isRegistering, setIsRegistering] = useState(Boolean(slug));
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!slug) {
      setEstudioPublico(null);
      return;
    }
    setIsRegistering(true);
    let cancelled = false;
    consultarEstudioPublicoPorSlug(slug).then((info) => {
      if (!cancelled) setEstudioPublico(info);
    });
    return () => {
      cancelled = true;
    };
  }, [slug]);
  
  // Password Reset State
  const [showResetModal, setShowResetModal] = useState(false);
  const [resetEmail, setResetEmail] = useState('');
  const [resetLoading, setResetLoading] = useState(false);
  const [resetMessage, setResetMessage] = useState(null);
  const [resetError, setResetError] = useState(null);

  // Form State
  const [nombre, setNombre] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);

  const handleResetPassword = async (e) => {
    e.preventDefault();
    if (!resetEmail) {
      setResetError("Por favor ingresa tu correo.");
      return;
    }
    try {
      setResetLoading(true);
      setResetError(null);
      setResetMessage(null);
      await sendPasswordReset(resetEmail);
      setResetMessage("Te hemos enviado un correo para restablecer tu contraseña. Revisa tu bandeja de entrada o SPAM.");
    } catch (err) {
      console.error(err);
      if (err.code === 'auth/user-not-found') {
        setResetError("No hay ninguna cuenta registrada con este correo.");
      } else if (err.code === 'auth/invalid-email') {
        setResetError("El formato del correo es inválido.");
      } else {
        setResetError("Ocurrió un error al intentar enviar el correo.");
      }
    } finally {
      setResetLoading(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!email || !password) {
      setError("Por favor completa todos los campos.");
      return;
    }
    if (isRegistering && !nombre) {
      setError("Por favor ingresa tu nombre.");
      return;
    }
    if (password.length < 6) {
      setError("La contraseña debe tener al menos 6 caracteres.");
      return;
    }
    if (isRegistering && password !== confirmPassword) {
      setError("Las contraseñas no coinciden.");
      return;
    }

    try {
      setIsLoading(true);
      setError(null);

      const authOptions = slug ? { slug, useCallable: true } : { useCallable: true };
      if (isRegistering) {
        await registerWithEmail(email, password, nombre, authOptions);
      } else {
        await loginWithEmail(email, password, rememberMe, authOptions);
      }
      
      navigate('/');
    } catch (err) {
      console.error(err);
      if (err.code === 'custom/not-invited') {
        setError("Todavía no te han cargado al sistema, por favor comunicate con algún profesor.");
      } else if (err.code === 'auth/invalid-credential' || err.code === 'auth/user-not-found' || err.code === 'auth/wrong-password') {
        setError("Correo o contraseña incorrectos.");
      } else if (err.code === 'auth/email-already-in-use') {
        setError("Este correo ya está registrado.");
      } else {
        setError(err.message || "Ocurrió un error. Verifica tus datos y vuelve a intentar.");
      }
      setIsLoading(false);
    }
  };

  const tituloMarca = estudioPublico?.nombre || 'LOTO';

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col justify-center px-5 font-sans py-10">
      
      {/* Branding */}
      <div className="text-center mb-8">
        <div className="w-56 h-44 mx-auto mb-3">
          <img 
            src="/logo.webp" 
            alt={`${tituloMarca} Logo`}
            className="w-full h-full object-contain drop-shadow-xl"
          />
        </div>
        <h1 className="text-4xl sm:text-5xl font-black tracking-wide font-serif text-transparent bg-clip-text bg-gradient-to-r from-[#24338F] via-[#3B4ED8] to-[#5366D6]">
          {tituloMarca}
        </h1>
        {slug && estudioPublico && !estudioPublico.activo && (
          <p className="text-xs font-bold text-red-500 mt-2">
            Este estudio se encuentra temporalmente pausado.
          </p>
        )}
      </div>

      {/* Auth Container */}
      <div className="bg-white rounded-3xl p-6 shadow-sm border border-gray-100">
        <h2 className="text-2xl font-black text-gray-800 mb-6 text-center">
          {isRegistering ? 'Crear Cuenta' : 'Iniciar Sesión'}
        </h2>

        {error && (
          <div className="bg-red-50 border border-red-100 text-red-600 p-3 rounded-xl text-sm font-semibold flex items-center mb-6">
            <AlertCircle size={18} className="mr-2 flex-shrink-0" />
            <p>{error}</p>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          
          {isRegistering && (
            <div>
              <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-2 ml-1">Nombre Completo</label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                  <User size={18} className="text-gray-400" />
                </div>
                <input 
                  type="text" 
                  autoComplete="name"
                  value={nombre}
                  onChange={(e) => setNombre(e.target.value)}
                  className="w-full pl-11 pr-4 py-3.5 bg-gray-50 border border-gray-200 rounded-2xl focus:bg-white focus:ring-2 focus:ring-primary-turnos focus:border-transparent transition-all text-gray-700 font-medium"
                  placeholder="Ej: Laura Gómez"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-2 ml-1">Correo Electrónico</label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                <Mail size={18} className="text-gray-400" />
              </div>
              <input 
                type="email" 
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full pl-11 pr-4 py-3.5 bg-gray-50 border border-gray-200 rounded-2xl focus:bg-white focus:ring-2 focus:ring-primary-turnos focus:border-transparent transition-all text-gray-700 font-medium"
                placeholder="tu@correo.com"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-2 ml-1">Contraseña</label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                <Lock size={18} className="text-gray-400" />
              </div>
              <input 
                type={showPassword ? "text" : "password"} 
                autoComplete={isRegistering ? "new-password" : "current-password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full pl-11 pr-12 py-3.5 bg-gray-50 border border-gray-200 rounded-2xl focus:bg-white focus:ring-2 focus:ring-primary-turnos focus:border-transparent transition-all text-gray-700 font-medium"
                placeholder="Mínimo 6 caracteres"
              />
              <button 
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute inset-y-0 right-0 pr-4 flex items-center text-gray-400 hover:text-gray-600 transition-colors"
              >
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>

          {isRegistering && (
            <div>
              <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-2 ml-1">Confirmar Contraseña</label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                  <Lock size={18} className="text-gray-400" />
                </div>
                <input 
                  type={showConfirmPassword ? "text" : "password"} 
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className={`w-full pl-11 pr-12 py-3.5 bg-gray-50 border rounded-2xl focus:bg-white focus:ring-2 focus:border-transparent transition-all text-gray-700 font-medium ${
                    confirmPassword && password !== confirmPassword
                      ? 'border-red-400 bg-red-50 focus:ring-red-400'
                      : 'border-gray-200 focus:ring-primary-turnos'
                  }`}
                  placeholder="Repetí tu contraseña"
                />
                <button 
                  type="button"
                  onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                  className="absolute inset-y-0 right-0 pr-4 flex items-center text-gray-400 hover:text-gray-600 transition-colors"
                >
                  {showConfirmPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
              {confirmPassword && password !== confirmPassword && (
                <p className="text-red-500 text-xs mt-1.5 ml-1 font-semibold flex items-center">
                  <AlertCircle size={14} className="mr-1 inline" />
                  Las contraseñas no coinciden.
                </p>
              )}
            </div>
          )}

          {!isRegistering && (
            <div className="flex items-center justify-between pt-2">
              <label className="flex items-center space-x-2 cursor-pointer group">
                <div className="relative flex items-center justify-center">
                  <input 
                    type="checkbox" 
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="peer appearance-none w-5 h-5 border-2 border-gray-300 rounded-md checked:bg-primary-turnos checked:border-primary-turnos transition-all"
                  />
                  <div className="absolute text-white opacity-0 peer-checked:opacity-100 pointer-events-none">
                    <svg className="w-3 h-3" viewBox="0 0 14 10" fill="none">
                      <path d="M1 5L4.5 8.5L13 1" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                    </svg>
                  </div>
                </div>
                <span className="text-sm font-medium text-gray-600 group-hover:text-gray-800 transition-colors">Recordarme</span>
              </label>
              
              <button type="button" onClick={() => setShowResetModal(true)} className="text-sm font-bold text-primary-turnos hover:text-blue-600 transition-colors">
                ¿Olvidaste tu clave?
              </button>
            </div>
          )}

          <button 
            type="submit"
            disabled={isLoading}
            className="w-full mt-6 bg-gray-800 hover:bg-gray-900 text-white font-bold py-4 rounded-2xl active:scale-[0.98] transition-all flex items-center justify-center shadow-md"
          >
            {isLoading ? (
              <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
            ) : (
              isRegistering ? 'Crear Cuenta' : 'Ingresar a mi perfil'
            )}
          </button>
        </form>

      </div>

      {/* Toggle Register/Login */}
      <div className="text-center mt-6">
        <p className="text-gray-500 font-medium">
          {isRegistering ? '¿Ya tenés una cuenta?' : '¿No tenés cuenta?'}
          <button 
            type="button"
            onClick={() => {
              setIsRegistering(!isRegistering);
              setConfirmPassword('');
              setError(null);
            }}
            className="ml-2 font-bold text-primary-turnos hover:text-blue-600 transition-colors"
          >
            {isRegistering ? 'Iniciar Sesión' : 'Crear una'}
          </button>
        </p>
      </div>

      {/* Developer Footer */}
      <div className="text-center mt-10 mb-4">
        <p className="text-sm text-gray-400 font-medium">
          Desarrollado por <a href="https://wa.me/5493541315119" target="_blank" rel="noopener noreferrer" className="font-bold text-rose-400 hover:text-pink-500 transition-colors">Franco Zvilling</a>
        </p>
      </div>

      {/* Password Reset Modal */}
      {showResetModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-gray-900 bg-opacity-50 backdrop-blur-sm">
          <div className="bg-white rounded-3xl w-full max-w-sm p-6 shadow-2xl relative">
            <button 
              onClick={() => {
                setShowResetModal(false);
                setResetMessage(null);
                setResetError(null);
                setResetEmail('');
              }}
              className="absolute top-4 right-4 text-gray-400 hover:bg-gray-100 p-2 rounded-full transition-colors"
            >
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
            
            <h3 className="text-xl font-black text-gray-800 mb-2">Recuperar Contraseña</h3>
            <p className="text-sm text-gray-500 mb-6">Ingresa tu correo electrónico y te enviaremos un enlace para que puedas elegir una nueva contraseña.</p>

            {resetError && (
              <div className="mb-4 p-3 bg-red-50 text-red-600 rounded-xl flex items-start space-x-2 text-sm font-medium border border-red-100">
                <AlertCircle size={18} className="mt-0.5 flex-shrink-0" />
                <span>{resetError}</span>
              </div>
            )}
            
            {resetMessage ? (
              <div className="mb-4 p-4 bg-green-50 text-green-700 rounded-xl flex flex-col items-center justify-center text-center space-y-2 border border-green-100">
                <svg className="w-10 h-10 text-green-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                <span className="font-medium text-sm">{resetMessage}</span>
                <button 
                  onClick={() => setShowResetModal(false)}
                  className="mt-2 text-green-700 font-bold underline text-sm"
                >
                  Volver al Login
                </button>
              </div>
            ) : (
              <form onSubmit={handleResetPassword}>
                <div className="mb-4">
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                      <Mail size={18} className="text-gray-400" />
                    </div>
                    <input 
                      type="email" 
                      value={resetEmail}
                      onChange={(e) => setResetEmail(e.target.value)}
                      className="w-full pl-11 pr-4 py-3 bg-gray-50 border border-gray-200 rounded-2xl focus:bg-white focus:ring-2 focus:ring-primary-turnos focus:border-transparent transition-all text-gray-700 font-medium"
                      placeholder="tu@correo.com"
                    />
                  </div>
                </div>
                <button 
                  type="submit"
                  disabled={resetLoading}
                  className="w-full bg-primary-turnos hover:bg-blue-600 text-white font-bold py-3 rounded-xl active:scale-[0.98] transition-all flex items-center justify-center shadow-md"
                >
                  {resetLoading ? (
                    <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                  ) : (
                    'Enviar Enlace'
                  )}
                </button>
              </form>
            )}
          </div>
        </div>
      )}

    </div>
  );
}
