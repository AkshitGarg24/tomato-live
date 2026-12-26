import unitConfig from './jest.config.mjs';

export default {
  ...unitConfig,
  testMatch: [
    '<rootDir>/test/integration/**/*.int-spec.ts',
    '<rootDir>/test/races/**/*.race-spec.ts',
    '<rootDir>/test/contract/**/*.contract-spec.ts',
  ],
  globalSetup: '<rootDir>/test/integration/setup/global-setup.ts',
  globalTeardown: '<rootDir>/test/integration/setup/global-teardown.ts',
  testTimeout: 60_000,
};
