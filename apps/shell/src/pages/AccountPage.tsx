import { apiRequest, useSession } from '@techstore/session';
import { Card } from '@techstore/ui';
import { useQuery } from '@tanstack/react-query';

/** Perfil OIDC (userinfo de Keycloak vía Kong). */
interface UserInfo {
  sub: string;
  email: string;
  name?: string;
}

export function AccountPage() {
  const roles = useSession((s) => s.user?.roles ?? []);
  const me = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => apiRequest<UserInfo>('/auth/me'),
  });
  const visible = roles.filter((r) => r === 'admin' || r === 'customer');
  return (
    <Card title="Mi cuenta" className="max-w-md">
      {me.isPending && <p className="text-sm text-slate-500">Cargando…</p>}
      {me.isError && <p className="text-sm text-red-600">{me.error.message}</p>}
      {me.data && (
        <dl className="grid grid-cols-3 gap-2 text-sm">
          <dt className="text-slate-500">Email</dt>
          <dd className="col-span-2" data-testid="account-email">
            {me.data.email}
          </dd>
          {me.data.name && (
            <>
              <dt className="text-slate-500">Nombre</dt>
              <dd className="col-span-2">{me.data.name}</dd>
            </>
          )}
          <dt className="text-slate-500">Roles</dt>
          <dd className="col-span-2">{visible.join(', ')}</dd>
        </dl>
      )}
    </Card>
  );
}
