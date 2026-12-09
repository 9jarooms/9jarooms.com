import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
    test: { include: ['src/**/*.test.ts'], environment: 'node' },
    // lets tests import app code that uses the "@/..." paths (same as tsconfig)
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
});
