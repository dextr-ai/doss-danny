import { defineConfig } from 'vitest/config';

// Only test/ (code, changed with approval) runs as tests: never files under hotels/ or elsewhere.
export default defineConfig({ test: { include: ['test/**/*.test.ts'] } });
