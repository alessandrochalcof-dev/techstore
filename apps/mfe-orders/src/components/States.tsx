import { Button, Card } from 'shell/ui';

export function Loading({ what }: { what: string }) {
  return (
    <div className="space-y-3" aria-busy="true">
      <p className="text-sm text-slate-500">Cargando {what}…</p>
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-16 animate-pulse rounded-lg bg-slate-200" />
      ))}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <Card>
      <p role="alert" className="text-sm text-red-700">
        {message}
      </p>
      <Button variant="secondary" className="mt-3" onClick={onRetry}>
        Reintentar
      </Button>
    </Card>
  );
}
