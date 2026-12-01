/**
 * Unit tests (pure TS + Angular) via jest-preset-angular. Run: npm test
 * Frame-budget tests (*.budget.spec.ts) time the code on the wall clock, so
 * they run on their own, with nothing else on the CPU: npm run test:budget
 * (jest.budget.config.js).
 */
module.exports = {
  preset: 'jest-preset-angular',
  setupFilesAfterEnv: ['<rootDir>/setup-jest.ts'],
  testMatch: ['<rootDir>/src/**/*.spec.ts'],
  testPathIgnorePatterns: ['/node_modules/', '\\.budget\\.spec\\.ts$'],
  testEnvironment: 'jsdom',
};
