// The chat evaluation runs as a vitest file so it shares the app's module resolution; it is never part of `npm test`.
import { defineConfig } from 'vitest/config';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  plugins: [svelte()],
  test: { include: ['scripts/chat-eval/**/*.eval.ts'], testTimeout: 0, hookTimeout: 0, fileParallelism: false }
});
