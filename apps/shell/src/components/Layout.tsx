import { Outlet } from 'react-router-dom';
import { Navbar } from './Navbar';
import { OrderToast } from './OrderToast';

export function Layout() {
  return (
    <div className="flex min-h-screen flex-col">
      <Navbar />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">
        <Outlet />
      </main>
      <footer className="border-t border-slate-200 py-4 text-center text-xs text-slate-500">
        TechStore · Desarrollo de Aplicaciones Web
      </footer>
      <OrderToast />
    </div>
  );
}
