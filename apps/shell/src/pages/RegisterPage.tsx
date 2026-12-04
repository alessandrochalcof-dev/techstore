import { useMutation } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { authApi, type Credentials } from '../api/client';
import { AuthForm } from '../components/AuthForm';

export function RegisterPage() {
  const navigate = useNavigate();
  const register = useMutation({
    mutationFn: (c: Credentials) => authApi.register(c),
    onSuccess: (user) => navigate('/login', { state: { registered: user.email } }),
  });

  return (
    <AuthForm
      title="Crear cuenta"
      submitLabel="Crear cuenta"
      pending={register.isPending}
      error={register.error?.message ?? null}
      onSubmit={(c) => register.mutate(c)}
      footer={
        <p className="text-sm text-slate-600">
          ¿Ya tienes cuenta?{' '}
          <Link to="/login" className="font-medium text-indigo-600 hover:underline">
            Inicia sesión
          </Link>
        </p>
      }
    />
  );
}
