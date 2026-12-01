import { defineConfig } from 'vitest/config';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// The svelte plugin lets a test render a component on the server (svelte/server) to look at its HTML.
export default defineConfig({ plugins: [svelte()], test: { include: ['tests/**/*.test.ts'] } });
