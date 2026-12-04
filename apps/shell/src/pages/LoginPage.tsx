import { useMutation } from '@tanstack/react-query';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { authApi, type Credentials } from '../api/client';
import { AuthForm } from '../components/AuthForm';
import { useSession } from '@techstore/session';

interface LocationState {
  from?: string;
  registered?: string;
}

export function LoginPage() {
  const navigate = useNavigate();
  const state = (useLocation().state ?? {}) as LocationState;
  const { setTokens, setUser, logout } = useSession();

  const login = useMutation({
    mutationFn: async (c: Credentials) => {
      setTokens(await authApi.login(c));
      try {
        setUser(await authApi.me());
      } catch (err) {
        logout();
        throw err;
      }
    },
    onSuccess: () => navigate(state.from ?? '/catalog', { replace: true }),
  });

  return (
    <AuthForm
      title="Iniciar sesión"
      submitLabel="Entrar"
      pending={login.isPending}
      error={login.error?.message ?? null}
      notice={state.registered ? `Cuenta ${state.registered} creada. Ya puedes entrar.` : null}
      onSubmit={(c) => login.mutate(c)}
      footer={
        <p className="text-sm text-slate-600">
          ¿No tienes cuenta?{' '}
          <Link to="/register" className="font-medium text-indigo-600 hover:underline">
            Regístrate
          </Link>
        </p>
      }
    />
  );
}
