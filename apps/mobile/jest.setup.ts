// Mocks comunes de módulos nativos para Jest (los componentes se prueban sin dispositivo).
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('@react-native-community/netinfo', () => ({
  addEventListener: jest.fn(() => jest.fn()),
  fetch: jest.fn(async () => ({ isConnected: true })),
}));
jest.mock('expo-image', () => {
  const { View } = require('react-native');
  return { Image: View };
});
