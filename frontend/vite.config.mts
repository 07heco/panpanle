import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

const root = fileURLToPath(new URL('.', import.meta.url));
const vueEntry = new URL('./index.html', import.meta.url);
const homeEntry = new URL('./legacy/home.html', import.meta.url);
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
          const home = pathname === '/' || pathname === '/index.html';
          const classic = pathname === '/terminal-shell.html';
          if (!home && !classic && !pages.includes(pathname.replace(/\/$/, ''))) return next();
          const query = new URL(req.url || '/', 'http://localhost').search;
          if (home && query && /(?:^|[?&])(view|secid)=/.test(query)) {
            res.statusCode = 302;
            res.setHeader('Location', '/terminal/' + query);
            res.end();
            return;
          }
          try {
            const template = await readFile(home ? homeEntry : classic ? legacyEntry : vueEntry, 'utf8');
            const html = home || classic ? template : await server.transformIndexHtml(req.url || '/', template);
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
