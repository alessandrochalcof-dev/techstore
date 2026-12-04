import { Button } from '@techstore/ui';
import { useQueryClient } from '@tanstack/react-query';
import { NavLink, useNavigate } from 'react-router-dom';
import { useSession } from '../store/session';

const linkClass = ({ isActive }: { isActive: boolean }) =>
  `rounded-md px-3 py-2 text-sm font-medium ${
    isActive ? 'bg-slate-800 text-white' : 'text-slate-300 hover:bg-slate-700 hover:text-white'
  }`;

export function Navbar() {
  const user = useSession((s) => s.user);
  const logout = useSession((s) => s.logout);
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const onLogout = () => {
    logout();
    queryClient.clear();
    navigate('/');
  };

  return (
    <header className="bg-slate-900">
      <nav className="mx-auto flex max-w-6xl items-center gap-2 px-4 py-3">
        <NavLink to="/" className="mr-4 text-lg font-bold text-white">
          TechStore
        </NavLink>
        <NavLink to="/" end className={linkClass}>
          Inicio
        </NavLink>
        <NavLink to="/catalog" className={linkClass}>
          Catálogo
        </NavLink>
        <div className="ml-auto flex items-center gap-2">
          {user ? (
            <>
              <NavLink to="/account" className={linkClass} data-testid="nav-user">
                {user.email}
              </NavLink>
              <Button variant="secondary" onClick={onLogout}>
                Salir
              </Button>
            </>
          ) : (
            <>
              <NavLink to="/login" className={linkClass}>
                Iniciar sesión
              </NavLink>
              <NavLink to="/register" className={linkClass}>
                Registrarse
              </NavLink>
            </>
          )}
        </div>
      </nav>
    </header>
  );
}
