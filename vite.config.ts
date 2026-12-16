import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        manifest: {
          name: 'NEXO PAY',
          short_name: 'NEXO PAY',
          description: 'Pagamentos Pix com criptoativos de forma simples e segura.',
          start_url: './',
          scope: './',
          display: 'standalone',
          orientation: 'portrait',
          background_color: '#0B1020',
          theme_color: '#0B1020',
          icons: [
            {
              src: 'pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
            },
            {
              src: 'pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
            },
            {
              src: 'pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
          navigateFallback: 'index.html',
          navigateFallbackDenylist: [/^\/api\//],
        },
      }),
    ],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('.', import.meta.url)),
      },
    },
    build: {
      // manualChunks: separa vendors pesados em chunks próprios
      // Rolldown/Vite 8 espera uma função (id, moduleInfo) => string | void
      rollupOptions: {
        output: {
          manualChunks(id) {
            // React + Router (core do app)
            if (id.includes('node_modules/react') || id.includes('node_modules/react-dom') || id.includes('node_modules/react-router')) {
              return 'vendor-react';
            }
            // Wagmi + Viem + TanStack Query (Web3)
            if (id.includes('node_modules/wagmi') || id.includes('node_modules/viem') || id.includes('node_modules/@tanstack/react-query')) {
              return 'vendor-wagmi';
            }
            // Reown AppKit (carteiras)
            if (id.includes('node_modules/@reown/appkit')) {
              return 'vendor-reown';
            }
            // UI/Utils diversos (qrcode, jsqr, zod, jose, etc.)
            if (id.includes('node_modules/qrcode') || id.includes('node_modules/jsqr') || id.includes('node_modules/zod') || id.includes('node_modules/jose')) {
              return 'vendor-ui';
            }
          },
        },
      },
      // Aumenta o limite de aviso de chunk (padrão 500kb)
      chunkSizeWarningLimit: 1000,
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
