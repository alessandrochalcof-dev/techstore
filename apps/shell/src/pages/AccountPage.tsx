import { Card } from '@techstore/ui';
import { useQuery } from '@tanstack/react-query';
import { authApi } from '../api/client';

export function AccountPage() {
  const me = useQuery({ queryKey: ['auth', 'me'], queryFn: authApi.me });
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
          <dt className="text-slate-500">Rol</dt>
          <dd className="col-span-2">{me.data.role}</dd>
          <dt className="text-slate-500">Alta</dt>
          <dd className="col-span-2">{new Date(me.data.createdAt).toLocaleString('es-PE')}</dd>
        </dl>
      )}
    </Card>
  );
}
