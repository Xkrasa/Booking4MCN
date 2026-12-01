/**
 * 集成用例专用配置（票 13）。
 *
 * 与根配置的区别只有 testMatch：只跑 `test/integration/**`，且**默认不参与**
 * `npm test`。启用条件见 `test/integration/support/guard.ts`：
 *   TEST_DATABASE_URL=postgres://.../booking_test TEST_DB_ALLOW=true npm run test:integration
 *
 * 用 --runInBand：并发用例靠"两个连接"制造竞争，不靠 jest 多 worker。
 */
const path = require('path');

module.exports = {
  rootDir: path.resolve(__dirname, '../..'),
  preset: 'ts-jest',
  testEnvironment: 'node',
  transform: {
    '^.+\\.tsx?$': [
      'ts-jest',
      { tsconfig: 'tsconfig.test.json', diagnostics: false },
    ],
  },
  setupFiles: ['reflect-metadata', '<rootDir>/test/setup-env.ts'],
  moduleNameMapper: {
    '^@server/(.*)$': '<rootDir>/server/$1',
    '^@shared/(.*)$': '<rootDir>/shared/$1',
    '^@/(.*)$': '<rootDir>/client/src/$1',
  },
  modulePathIgnorePatterns: ['<rootDir>/.scratch/'],
  testMatch: ['<rootDir>/test/integration/**/*.spec.ts'],
  testTimeout: 30000,
};
