import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { createReadStream, existsSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolve } from 'node:path';

const publicRoot = resolve(import.meta.dirname, 'public');

function compressedRoutingData() {
  const middleware = (assetRoot: string) => (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    if (!['GET', 'HEAD'].includes(request.method ?? '') || !request.url) return next();
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    if (!/^\/data\/.*\.(?:rcg|rcs)(?:\.br)?$/.test(pathname)) return next();
    const requestedPath = resolve(assetRoot, `.${pathname}`);
    const compressedPath = pathname.endsWith('.br') ? requestedPath : `${requestedPath}.br`;
    if (!requestedPath.startsWith(`${assetRoot}/`) || !existsSync(compressedPath)) return next();
    const size = statSync(compressedPath).size;
    response.statusCode = 200;
    response.setHeader('Content-Type', 'application/octet-stream');
    response.setHeader('Content-Encoding', 'br');
    response.setHeader('Content-Length', size);
    response.setHeader('Cache-Control', 'no-cache');
    response.setHeader('Vary', 'Accept-Encoding');
    if (request.method === 'HEAD') return response.end();
    createReadStream(compressedPath).pipe(response);
  };
  return {
    name: 'compressed-routing-data',
    configureServer(server: { middlewares: { use(handler: ReturnType<typeof middleware>): void } }) { server.middlewares.use(middleware(publicRoot)); },
    configurePreviewServer(server: { middlewares: { use(handler: ReturnType<typeof middleware>): void } }) { server.middlewares.use(middleware(resolve(import.meta.dirname, 'dist'))); },
  };
}

export default defineConfig({
  plugins: [compressedRoutingData(), react()],
  base: './',
  build: {
    sourcemap: true,
    target: 'es2022',
  },
  test: {
    environment: 'jsdom',
  },
});
