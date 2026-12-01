import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

const root = fileURLToPath(new URL('.', import.meta.url));
const vueEntry = new URL('./index.html', import.meta.url);
const legacyEntry = new URL('./legacy/index.html', import.meta.url);
const passwordModule = new URL('./password-hash.mjs', import.meta.url);
const pages = ['/data-center', '/terminal', '/history', '/account', '/market', '/community', '/returns'];

export default defineConfig(({ command }) => ({
  root,
  base: command === 'build' ? '/data-center/' : '/',
  publicDir: 'legacy',
  build: { outDir: 'dist/data-center', copyPublicDir: false, emptyOutDir: false },
  plugins: [
    vue(),
    {
      name: 'panpanle-page-entries',
      configureServer(server) {
        server.middlewares.use(async (req, res, next) => {
          if (req.method !== 'GET' && req.method !== 'HEAD') return next();
          const pathname = (req.url || '/').split('?')[0];
          if (pathname === '/js/password-hash.mjs') {
            try {
              const script = await readFile(passwordModule);
              res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
              res.setHeader('Cache-Control', 'no-store');
              res.end(req.method === 'HEAD' ? undefined : script);
            } catch (error) {
              next(error);
            }
            return;
          }
          const classic = pathname === '/' || pathname === '/index.html';
          if (!classic && !pages.includes(pathname.replace(/\/$/, ''))) return next();
          try {
            const template = await readFile(classic ? legacyEntry : vueEntry, 'utf8');
            const html = classic ? template : await server.transformIndexHtml(req.url || '/', template);
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store');
            res.end(req.method === 'HEAD' ? undefined : html);
          } catch (error) {
            next(error);
          }
        });
      },
    },
  ],
  server: {
    proxy: {
      '^/(?:api|data/offline)(?:/|$)': process.env.PANPANLE_SERVER_URL || 'http://localhost:3000',
    },
  },
}));
