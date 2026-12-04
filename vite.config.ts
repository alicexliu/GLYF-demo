import { defineConfig } from 'vite'

export default defineConfig({
    optimizeDeps: {
        exclude: ["glyf"],
    },
    build: {
        target: 'esnext'
    },
    base: process.env.GITHUB_ACTIONS_BASE || undefined
})
