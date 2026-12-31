import { readFileSync } from 'node:fs';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { API_PREFIXES } from './src/api/prefixes.js';
import { fontBootScript } from './src/lib/font.js';
import { themeBootScript } from './src/lib/theme.js';
import { appChromeColors } from './src/styles/palette.js';

/**
 * The app is served by the API process under `/app/` (GG_WEB_DIST), so its routes never collide
 * with API paths such as `/loops` or `/runs`. In development Vite serves it and proxies the API.
 */
export const APP_BASE = '/app/';

const API_TARGET = process.env['GG_API_URL'] ?? 'http://127.0.0.1:4747';

/**
 * The colours that cannot be CSS variables (the `theme-color` meta tag and the web manifest) are
 * read from the design tokens at build time, so they follow the palette: each theme's header
 * (`--surface-inverse`) and page (`--surface-app`). The manifest uses the dark default (#7, #11).
 */
const TOKENS = readFileSync(new URL('./src/styles/tokens.css', import.meta.url), 'utf8');
const CHROME = { dark: appChromeColors(TOKENS, 'dark'), light: appChromeColors(TOKENS, 'light') };

/**
 * Adds to index.html's <head>, right after the charset and ahead of the stylesheet: the
 * `theme-color` meta tag with the default (dark) header colour and both themes' colours as data-dark
 * and data-light, then the inline boot scripts that show the stored theme (src/lib/theme.ts) and
 * the stored font (src/lib/font.ts, which also preloads that font's files) before first paint.
 */
function themeHead(): Plugin {
  const charset = '<meta charset="UTF-8" />';
  const meta =
    `<meta name="theme-color" content="${CHROME.dark.themeColor}" ` +
    `data-dark="${CHROME.dark.themeColor}" data-light="${CHROME.light.themeColor}" />`;
  return {
    name: 'graphgoblin-theme-head',
    transformIndexHtml: (html) => {
      if (!html.includes(charset))
        throw new Error(`index.html needs ${charset} for the theme head`);
      return html.replace(
        charset,
        `${charset}
    ${meta}
    <script>${themeBootScript()}</script>
    <script>${fontBootScript(APP_BASE)}</script>`,
      );
    },
  };
}

export default defineConfig({
  base: APP_BASE,
  plugins: [
    react(),
    tailwindcss(),
    themeHead(),
    VitePWA({
      registerType: 'prompt',
      // The app registers the worker itself through workbox-window (src/pwa/register.ts) so the
      // update flow is explicit and testable.
      injectRegister: false,
      strategies: 'generateSW',
      scope: APP_BASE,
      base: APP_BASE,
      includeAssets: ['favicon.svg', 'icons/*.png'],
      manifest: {
        id: APP_BASE,
        name: 'GraphGoblin',
        short_name: 'GraphGoblin',
        description: 'Design, run, and observe agent loops.',
        start_url: APP_BASE,
        scope: APP_BASE,
        display: 'standalone',
        background_color: CHROME.dark.backgroundColor,
        theme_color: CHROME.dark.themeColor,
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: 'icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // Precache the app shell only. API responses are never cached: there is no runtime
        // caching, and navigations outside /app/ are never answered from the cache.
        // The fonts are part of the shell, every face Settings offers included (public/fonts), so
        // the offline app keeps whichever typeface was chosen.
        globPatterns: ['**/*.{js,css,html,svg,png,webmanifest,woff2}'],
        // Local wake assets belong to the separate Goblin client cache.
        globIgnores: ['hands-free/**'],
        navigateFallback: `${APP_BASE}index.html`,
        navigateFallbackAllowlist: [/^\/app\//],
        runtimeCaching: [],
        cleanupOutdatedCaches: true,
        clientsClaim: false,
        skipWaiting: false,
        importScripts: ['chat-update-worker.js'],
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
      },
      devOptions: { enabled: false },
    }),
  ],
  server: {
    port: 5173,
    proxy: Object.fromEntries(API_PREFIXES.map((prefix) => [prefix, API_TARGET])),
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    chunkSizeWarningLimit: 4096,
  },
});
