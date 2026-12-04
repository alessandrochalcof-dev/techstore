import { defineConfig } from 'vitest/config';

export default defineConfig({
  define: { __API_URL__: JSON.stringify('http://kong.test/api') },
  test: { include: ['test/**/*.test.ts'] },
});
