import unitConfig from './jest.config.mjs';

export default {
  ...unitConfig,
  testMatch: ['<rootDir>/test/integration/**/*.int-spec.ts'],
  globalSetup: '<rootDir>/test/integration/setup/global-setup.ts',
  globalTeardown: '<rootDir>/test/integration/setup/global-teardown.ts',
  testTimeout: 60_000,
};
