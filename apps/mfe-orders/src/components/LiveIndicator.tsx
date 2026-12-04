import type { StreamState } from '../useOrderStream';

const styles: Record<StreamState, { dot: string; text: string }> = {
  live: { dot: 'bg-green-500', text: 'Actualización en vivo' },
  connecting: { dot: 'bg-amber-400 animate-pulse', text: 'Conectando…' },
  offline: { dot: 'bg-red-500', text: 'Sin conexión en vivo, reintentando…' },
};

export function LiveIndicator({ state }: { state: StreamState }) {
  const s = styles[state];
  return (
    <p
      className="flex items-center justify-end gap-2 text-xs text-slate-500"
      data-testid="live-indicator"
      data-state={state}
    >
      <span className={`h-2 w-2 rounded-full ${s.dot}`} aria-hidden />
      {s.text}
    </p>
  );
}
