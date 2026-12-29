import tailwind from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const api = process.env.API_PROXY ?? 'http://localhost:4000'
// In development and in production the browser only talks to its own address, so login cookies stay first-party.
const proxy = { '/api': api, '/socket.io': { target: api, ws: true } }
export default defineConfig({ plugins: [react(), tailwind()], server: { port: 5173, proxy }, preview: { port: 4173, proxy }, // Nothing inline: the Content Security Policy only allows fonts from our own address.
  build: { target: 'es2022', assetsInlineLimit: 0, sourcemap: false } })
