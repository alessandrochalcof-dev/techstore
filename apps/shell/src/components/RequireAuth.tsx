import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useSession } from '../store/session';

export function RequireAuth({ children }: { children: ReactNode }) {
  const tokens = useSession((s) => s.tokens);
  const location = useLocation();
  if (!tokens) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return <>{children}</>;
}
