import unitConfig from './jest.config.mjs';

// Asks the real Gemini. Started by hand, never in CI.
export default {
  ...unitConfig,
  testMatch: ['<rootDir>/test/evaluation/**/*.eval-spec.ts'],
  testTimeout: 120_000,
};
