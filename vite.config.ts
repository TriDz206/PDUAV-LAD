import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig(({ command }) => ({
  base: command === 'build' ? '/PDUAV-LAD/' : '/',
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
  },
}))
