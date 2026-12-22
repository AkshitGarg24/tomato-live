import unitConfig from './jest.config.mjs';

export default {
  ...unitConfig,
  testMatch: ['<rootDir>/test/integration/**/*.int-spec.ts'],
};
