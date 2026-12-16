import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

// The API port is PORT in ../.env (the file the API server reads), so note_me can run beside
// beginning_me (which uses 3000 / 5173). Read from the file, not process.env: a PORT already
// set in the shell or by a launcher belongs to this dev server, not to the API.
function apiPortFromEnvFile(): string {
  try {
    return parseEnv(readFileSync(new URL('../.env', import.meta.url), 'utf8')).PORT ?? '3000';
  } catch {
    return '3000'; // no .env
  }
}
const apiPort = process.env.NOTE_ME_API_PORT ?? apiPortFromEnvFile();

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
  build: {
    target: 'es2022',
    rolldownOptions: {
      output: {
        // Libraries in files of their own: they change rarely, so an app update leaves
        // them cached, and no single file is too big.
        codeSplitting: {
          groups: [
            {
              name(id: string) {
                if (!id.includes('node_modules')) return null;
                if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return 'react';
                if (/[\\/]node_modules[\\/](dexie|dexie-react-hooks)[\\/]/.test(id)) return 'dexie';
                if (/[\\/]node_modules[\\/](i18next|react-i18next|html-parse-stringify|void-elements)[\\/]/.test(id)) return 'i18n';
                if (/[\\/]node_modules[\\/]@dnd-kit[\\/]/.test(id)) return 'dnd-kit';
                return null;
              },
            },
          ],
        },
      },
    },
  },
});
