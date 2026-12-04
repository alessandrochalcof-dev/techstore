import { Link } from 'react-router-dom';

export function NotFoundPage() {
  return (
    <div className="text-center">
      <h1 className="text-2xl font-bold text-slate-900">Página no encontrada</h1>
      <Link to="/" className="mt-4 inline-block text-indigo-600 hover:underline">
        Volver al inicio
      </Link>
    </div>
  );
}
