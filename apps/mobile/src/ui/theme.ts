/** Paleta de la web (Tailwind slate / indigo) para que la app se vea igual. */
export const colors = {
  header: '#0f172a', // slate-900
  bg: '#f8fafc', // slate-50
  card: '#ffffff',
  border: '#e2e8f0', // slate-200
  text: '#0f172a',
  muted: '#475569', // slate-600
  subtle: '#64748b', // slate-500
  primary: '#4f46e5', // indigo-600
  primarySoft: '#e0e7ff', // indigo-100
  danger: '#b91c1c', // red-700
  white: '#ffffff',
  status: {
    PENDING: { bg: '#fef3c7', fg: '#92400e', dot: '#f59e0b' }, // amber
    CONFIRMED: { bg: '#dcfce7', fg: '#166534', dot: '#22c55e' }, // green
    CANCELLED: { bg: '#fee2e2', fg: '#991b1b', dot: '#ef4444' }, // red
  },
} as const;

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 } as const;
