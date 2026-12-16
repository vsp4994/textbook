import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import packageJson from './package.json' with { type: 'json' }

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version),
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      workbox: {
        globPatterns: ['**/*.{js,css,html,woff2,woff}'],
        // Legal documents must never fall back to the SPA shell.
        navigateFallbackDenylist: [/\/(?:about|privacy|terms)\.html(?:\?|$)/],
        // Remix Icon adds ?t= to font URLs; Vite's hashed filenames already version these assets.
        ignoreURLParametersMatching: [/^utm_/, /^fbclid$/, /^t$/, /^(?:lang|theme|embedded)$/],
      },

      includeAssets: [
        'favicon.png',
        'apple-touch-icon.png',
        'app-icon-192.png',
        'app-icon-512.png',
      ],

      manifest: {
        name: 'Textbook',
        short_name: 'Textbook',
        description: 'Your personal all-in-one notes and productivity app',

        theme_color: '#9e7900',
        background_color: '#000000',

        display: 'standalone',

        lang: 'en',

        start_url: '/textbook/',
        scope: '/textbook/',

        icons: [
          {
            src: '/textbook/app-icon-192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: '/textbook/app-icon-512.png',
            sizes: '512x512',
            type: 'image/png',
          },
          {
            src: '/textbook/app-icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
        ],

        share_target: {
          action: '/textbook/',
          method: 'GET',
          enctype: 'application/x-www-form-urlencoded',
          params: {
            title: 'shared_title',
            text: 'shared_text',
            url: 'shared_url',
          },
        },
      },
    }),
  ],
  base: '/textbook/',
})
