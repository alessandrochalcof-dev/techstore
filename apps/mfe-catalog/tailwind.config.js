/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/**/*.{ts,tsx}', '../../packages/ui/src/**/*.{ts,tsx}'],
  // El reset (preflight) lo aplica el Shell; el remote solo aporta utilidades.
  corePlugins: { preflight: false },
  theme: { extend: {} },
  plugins: [],
};
