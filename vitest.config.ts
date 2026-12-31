import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        include: ['test/**/*.test.ts'],
        testTimeout: 30000,
        hookTimeout: 30000,
        // 結合テストは 1 つのサーバーを共有する。並行させると、ほかのテストの人数や通知が混ざる
        fileParallelism: false,
        execArgv: ['--max-old-space-size=8192'],
    },
});
