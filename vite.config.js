import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'VITE_')
  if (mode === 'production' && !env.VITE_API_URL) {
    throw new Error('Set VITE_API_URL to the deployed API URL before building for production')
  }
  return {
    plugins: [react()],
    server: {
      fs: {
        deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/db.json', '**/db.json.*', '**/backups/**', '**/browser-artifacts/**', '**/server/**', '**/*.seed.json'],
      },
    },
  }
})
