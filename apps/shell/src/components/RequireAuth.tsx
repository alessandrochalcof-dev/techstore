import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useSession } from '@techstore/session';

export function RequireAuth({ children }: { children: ReactNode }) {
  const status = useSession((s) => s.status);
  const location = useLocation();
  if (status === 'loading') return null;
  if (status !== 'authenticated')
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return <>{children}</>;
}
