import { defineConfig } from 'vite'

export default defineConfig({
    optimizeDeps: {
        exclude: ["glyf"],
    },
    build: {
        target: 'esnext',
        rollupOptions: {
            input: { main: 'index.html', stress: 'stress.html' }
        }
    },
    base: './',
})
