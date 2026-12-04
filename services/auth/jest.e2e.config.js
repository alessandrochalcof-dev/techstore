/** Prueba de integración: requiere Postgres en marcha (`make up`). */
module.exports = {
  testEnvironment: 'node',
  rootDir: '.',
  testRegex: 'test/.*\\.e2e-spec\\.ts$',
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
  globalSetup: '<rootDir>/test/e2e-global-setup.js',
  setupFiles: ['<rootDir>/test/e2e-env.js'],
  testTimeout: 30000,
};
