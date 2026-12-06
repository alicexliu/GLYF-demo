import { defineConfig } from 'vite'

export default defineConfig({
    optimizeDeps: {
        exclude: ["glyf"],
    },
    build: {
        target: 'esnext'
    },
    base: './',
})
