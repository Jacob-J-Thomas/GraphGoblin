import { existsSync } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyReply } from 'fastify';

/** Where the web app is mounted. Its client-side routes live under it, never on API paths. */
export const WEB_PREFIX = '/app/';
export const GOBLIN_PREFIX = '/goblin/';

/** Files that must be revalidated on every load so a new build is noticed (docs/09). */
const NO_CACHE = new Set(['index.html', 'sw.js', 'manifest.webmanifest', 'registerSW.js']);

function cacheHeaders(reply: FastifyReply, filePath: string): void {
  const name = basename(filePath);
  if (NO_CACHE.has(name)) {
    reply.header('cache-control', 'no-cache');
  } else if (/[\\/]assets[\\/]/.test(filePath)) {
    // Vite fingerprints everything under assets/, so it can be cached forever.
    reply.header('cache-control', 'public, max-age=31536000, immutable');
  }
}

// The static plugin enumerates exact names at boot. During a coordinated
// rebuild a new Vite entry may appear before restart. Restrict late binding
// to regular files in the same asset directory, never arbitrary new paths.
const entryName = /^assets\/[a-zA-Z0-9_-]{1,160}\.(js|css)$/;

async function available(dist: string, name: string): Promise<boolean> {
  if (!entryName.test(name)) return false;
  try {
    if (!(await lstat(join(dist, 'assets'))).isDirectory()) return false;
    const file = await lstat(join(dist, name));
    return file.isFile() && file.nlink === 1 && file.size > 0;
  } catch {
    return false;
  }
}

/**
 * Serve the built web app (`GG_WEB_DIST`) under `/app/` with an SPA fallback: any `/app/...` path
 * that is not a file and has no extension answers with `index.html`, so client-side routes survive
 * a reload. `/` and `/app` redirect to `/app/`. API routes are untouched. Does nothing when the
 * directory does not exist, so the API runs without a web build.
 */
export async function registerStatic(
  app: FastifyInstance,
  webDist: string | undefined,
  goblinDist?: string,
): Promise<void> {
  await registerShell(app, webDist, WEB_PREFIX, true);
  await registerShell(app, goblinDist, GOBLIN_PREFIX, false);
}

async function registerShell(
  app: FastifyInstance,
  dist: string | undefined,
  prefix: string,
  redirectRoot: boolean,
): Promise<void> {
  if (!dist || !existsSync(join(dist, 'index.html'))) return;

  await app.register(async (scope) => {
    await scope.register(fastifyStatic, {
      root: dist,
      prefix,
      wildcard: false,
      index: false,
      cacheControl: false,
      setHeaders: cacheHeaders,
      schemaHide: true,
    });

    const sendShell = async (reply: FastifyReply) => {
      reply.header('cache-control', 'no-cache');
      // Return the exact HTML checked, so a build cannot switch index.html
      // between validation and send. Incomplete builds cannot signal readiness.
      const html = await readFile(join(dist, 'index.html'), 'utf8').catch(() => '');
      const references = [...html.matchAll(/(?:src|href)=["']([^"']+)["']/g)]
        .map((match) => match[1] ?? '')
        .filter((url) => url.startsWith(prefix + 'assets/') && /\.(js|css)$/.test(url));
      if (
        !html ||
        references.length > 48 ||
        !(
          await Promise.all(references.map((url) => available(dist, url.slice(prefix.length))))
        ).every(Boolean)
      ) {
        return reply.code(503).type('text/plain').send('Web build is incomplete.');
      }
      return reply.type('text/html; charset=utf-8').send(html);
    };

    scope.get(prefix, { schema: { hide: true } }, (_request, reply) => sendShell(reply));
    scope.get(`${prefix}*`, { schema: { hide: true } }, async (request, reply) => {
      const path = (request.url.split('?')[0] ?? '').slice(prefix.length);
      if (await available(dist, path)) return reply.sendFile(path);
      const last = path.split('/').pop() ?? '';
      // A missing asset is a 404, not the shell; only extension-less paths are client routes.
      if (last.includes('.')) return reply.callNotFound();
      return sendShell(reply);
    });
    scope.get(prefix.slice(0, -1), { schema: { hide: true } }, (_request, reply) =>
      reply.redirect(prefix),
    );
    if (redirectRoot)
      scope.get('/', { schema: { hide: true } }, (_request, reply) => reply.redirect(prefix));
  });
}
