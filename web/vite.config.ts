import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// The API port comes from ../.env (PORT), so note_me can run beside beginning_me (which uses 3000 / 5173).
try {
  process.loadEnvFile(new URL('../.env', import.meta.url));
} catch {
  // no .env: defaults below
}
const apiPort = process.env.PORT ?? '3000';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'script',
      includeAssets: ['icons/icon.svg'],
      manifest: {
        name: 'note_me — โน้ตส่วนตัว',
        short_name: 'note_me',
        description: 'โน้ตและ to-do ส่วนตัว ใช้งานออฟไลน์ได้',
        lang: 'th',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#fff6f7',
        theme_color: '#fff6f7',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        // Long-press the app icon on Android -> "จดด่วน" (FR-4.5)
        shortcuts: [
          {
            name: 'จดด่วน',
            short_name: 'จดด่วน',
            description: 'Quick capture',
            url: '/?capture=1',
            icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
          },
        ],
      },
      workbox: {
        // New versions take over on the next load instead of waiting for every tab to close.
        skipWaiting: true,
        clientsClaim: true,
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//],
        globPatterns: ['**/*.{js,css,html,svg,png,webmanifest,woff2}'],
      },
    }),
  ],
  server: {
    port: Number(process.env.WEB_DEV_PORT ?? 5174),
    strictPort: true,
    proxy: { '/api': `http://127.0.0.1:${apiPort}` },
  },
  build: { target: 'es2022' },
});
