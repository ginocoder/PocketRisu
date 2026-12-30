import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'

// Only shared algorithms enter this bundle. Browser wrappers and UI modules
// must stay out: Node parity tests run without DOM globals to enforce that seam.
export default defineConfig({
    resolve: { alias: { src: fileURLToPath(new URL('./src', import.meta.url)) }, conditions: ['node'] },
    build: {
        target: 'node24', outDir: 'server/node/headless-generated', emptyOutDir: true,
        sourcemap: true, minify: false,
        lib: { entry: 'src/ts/headless/characterRuntime.ts', formats: ['cjs'], fileName: () => 'character-runtime.cjs' },
    },
})
