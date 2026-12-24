import { existsSync } from 'node:fs'
import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { type Plugin, runnerImport, searchForWorkspaceRoot } from 'vite'
import { defineConfig } from 'vitest/config'

import { addPrivacySections, type PrivacySection } from './src/legal/privacy-sections.ts'

// `virtual:bsf-extensions`: the extensions built in (docs/extensions.md). None, unless
// BSF_EXTENSIONS names their module (an absolute path).
const chosen = process.env.BSF_EXTENSIONS
if (chosen && !(path.isAbsolute(chosen) && existsSync(chosen))) throw new Error(`BSF_EXTENSIONS must be the absolute path of a module: ${chosen}`)
const extensions = chosen || path.resolve(import.meta.dirname, 'src/extensions/none.ts')
const alias = { '@': path.resolve(import.meta.dirname, './src'), 'virtual:bsf-extensions': extensions }

/** Tailwind looks for classes in this folder only: add the extension's. */
const extensionStyles: Plugin = {
  name: 'bsf-extension-styles',
  enforce: 'pre',
  transform: (code, id) => (id.split('?')[0] === path.resolve(import.meta.dirname, 'src/index.css') ? `${code}\n@source ${JSON.stringify(path.dirname(extensions))};\n` : null),
}

/** Writes the extensions' `privacySections` into privacy.html. The extensions' module runs in
 * Node for that; its screens and player are behind `load`, so they don't. Last of the HTML
 * steps ('post'), so that nothing reads the text as HTML or as a %VARIABLE% again. */
const extensionPrivacy: Plugin = {
  name: 'bsf-extension-privacy',
  transformIndexHtml: {
    order: 'post',
    handler: async (html, { path: page }) => {
      if (page !== '/privacy.html') return
      const { module } = await runnerImport<{ privacySections?: PrivacySection[] }>(extensions, { logLevel: 'error', resolve: { alias } })
      return addPrivacySections(html, module.privacySections ?? [])
    },
  },
}

// One build, served from three places:
//   admin site /           → index.html (admin, /test, /pair), and privacy.html and terms.html
//                            (/privacy, /terms: filled in by docker/30-legal-pages.sh)
//   car host /car/         → play.html (the Emby car player) and inject.js (loaded by
//                            Emby's own page). nginx strips the /car prefix.
//   Immich car host        → play.html and immich-inject.js under /_backseatfin/
//                            (immich-host.conf.template).
// base './' keeps every asset URL relative, so the same files work under all of them.
export default defineConfig({
  base: './',
  plugins: [...(chosen ? [extensionStyles] : []), extensionPrivacy, react(), tailwindcss()],
  resolve: {
    alias,
    // An extension outside this folder uses the app's own copies.
    dedupe: chosen ? ['react', 'react-dom', '@tanstack/react-query', 'lucide-react'] : [],
  },
  build: {
    rollupOptions: {
      input: {
        main: path.resolve(import.meta.dirname, 'index.html'),
        play: path.resolve(import.meta.dirname, 'play.html'),
        privacy: path.resolve(import.meta.dirname, 'privacy.html'),
        terms: path.resolve(import.meta.dirname, 'terms.html'),
        inject: path.resolve(import.meta.dirname, 'src/inject/main.ts'),
        'immich-inject': path.resolve(import.meta.dirname, 'src/immich/inject.ts'),
      },
      output: {
        // Emby's page (/car/inject.js) and Immich's reference these by a fixed name (no hash).
        entryFileNames: (chunk) => (['inject', 'immich-inject'].includes(chunk.name) ? '[name].js' : 'assets/[name]-[hash].js'),
      },
    },
  },
  server: {
    fs: { allow: [searchForWorkspaceRoot(import.meta.dirname), path.dirname(extensions)] },
    proxy: {
      '/api': { target: 'http://localhost:8000', ws: true },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    // Well above Testing Library's 5 s wait (src/test/setup.ts): a test whose screen is
    // slow under the full suite's load should finish, not hit this first.
    testTimeout: 15_000,
  },
})
