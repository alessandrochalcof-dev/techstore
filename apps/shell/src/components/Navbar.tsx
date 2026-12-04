import { useSession } from '@techstore/session';
import { Button } from '@techstore/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useCartCount } from './useCartCount';

const linkClass = ({ isActive }: { isActive: boolean }) =>
  `block rounded-md px-3 py-2 text-sm font-medium ${
    isActive ? 'bg-slate-800 text-white' : 'text-slate-300 hover:bg-slate-700 hover:text-white'
  }`;

export function Navbar() {
  const user = useSession((s) => s.user);
  const logout = useSession((s) => s.logout);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const cartCount = useCartCount();
  const [open, setOpen] = useState(false);

  const onLogout = () => {
    logout();
    queryClient.clear();
    setOpen(false);
    navigate('/');
  };
  const close = () => setOpen(false);

  const links = (
    <>
      <NavLink to="/" end className={linkClass} onClick={close}>
        Inicio
      </NavLink>
      <NavLink to="/catalog" className={linkClass} onClick={close}>
        Catálogo
      </NavLink>
      {user && (
        <NavLink to="/orders" className={linkClass} onClick={close}>
          Mis pedidos
        </NavLink>
      )}
    </>
  );

  const session = user ? (
    <>
      <NavLink to="/account" className={linkClass} data-testid="nav-user" onClick={close}>
        {user.email}
      </NavLink>
      <Button variant="secondary" onClick={onLogout}>
        Salir
      </Button>
    </>
  ) : (
    <>
      <NavLink to="/login" className={linkClass} onClick={close}>
        Iniciar sesión
      </NavLink>
      <NavLink to="/register" className={linkClass} onClick={close}>
        Registrarse
      </NavLink>
    </>
  );

  return (
    <header className="bg-slate-900">
      <nav className="mx-auto flex max-w-6xl items-center gap-2 px-4 py-3">
        <NavLink to="/" className="mr-4 text-lg font-bold text-white">
          TechStore
        </NavLink>
        <div className="hidden items-center gap-1 md:flex">{links}</div>
        <div className="ml-auto flex items-center gap-2">
          <NavLink
            to="/cart"
            className={linkClass}
            aria-label={`Carrito (${cartCount ?? 0} productos)`}
            onClick={close}
          >
            Carrito
            {cartCount !== null && (
              <span
                data-testid="cart-count"
                className="ml-2 inline-flex min-w-6 justify-center rounded-full bg-indigo-500 px-2 text-xs font-bold text-white"
              >
                {cartCount}
              </span>
            )}
          </NavLink>
          <div className="hidden items-center gap-2 md:flex">{session}</div>
          <button
            type="button"
            className="rounded-md p-2 text-slate-300 hover:bg-slate-700 md:hidden"
            aria-label="Menú"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            ☰
          </button>
        </div>
      </nav>
      {open && (
        <div className="space-y-1 border-t border-slate-800 px-4 py-3 md:hidden">
          {links}
          {session}
        </div>
      )}
    </header>
  );
}
