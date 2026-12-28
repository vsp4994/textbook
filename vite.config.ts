import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import packageJson from './package.json' with { type: 'json' }

const PUBLIC_HTML_PAGES = ['about.html', 'privacy.html', 'terms.html'].flatMap(
  (page) => [page, `fr/${page}`],
)

// Capture the build date once so all published policies use the same UTC day.
const PUBLIC_PAGE_DATE = new Date()

const renderPublicPage = async (publicDir: string, page: string): Promise<string> => {
  const template = await readFile(resolve(publicDir, page), 'utf8')
  const locale = page.startsWith('fr/') ? 'fr-FR' : 'en-GB'
  const localizedDate = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(PUBLIC_PAGE_DATE)

  return template
    .replaceAll('%APP_VERSION%', packageJson.version)
    .replaceAll('%RELEASE_DATE%', localizedDate)
}

const versionPublicPages = (): Plugin => {
  let publicDir: string

  return {
    name: 'textbook-public-page-version',
    configResolved(config) {
      publicDir = config.publicDir
    },
    configureServer({ config, middlewares }) {
      middlewares.use(async (request, response, next) => {
        const pathname = request.url?.split('?', 1)[0]
        const page = PUBLIC_HTML_PAGES.find((path) => pathname === `${config.base}${path}`)
        if (!page || (request.method !== 'GET' && request.method !== 'HEAD')) return next()

        try {
          const html = await renderPublicPage(publicDir, page)
          response.setHeader('Content-Type', 'text/html; charset=utf-8')
          response.setHeader('Cache-Control', 'no-cache')
          response.end(request.method === 'HEAD' ? undefined : html)
        } catch (error) {
          next(error)
        }
      })
    },
    async generateBundle() {
      // Vite normally copies public files verbatim. Emit the rendered pages
      // at the same paths before Workbox precaches the production output.
      for (const page of PUBLIC_HTML_PAGES) {
        this.emitFile({ type: 'asset', fileName: page, source: await renderPublicPage(publicDir, page) })
      }
    },
  }
}

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version),
  },
  plugins: [
    react(),
    versionPublicPages(),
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
