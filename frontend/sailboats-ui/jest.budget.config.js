/**
 * Frame-budget tests: how long the code takes per frame, on the wall clock.
 * Run them alone (npm run test:budget, which runs in band): next to a dozen
 * other test workers the machine's own pauses would be measured instead.
 */
const base = require('./jest.config');

module.exports = {
  ...base,
  testMatch: ['<rootDir>/src/**/*.budget.spec.ts'],
  testPathIgnorePatterns: ['/node_modules/'],
};
