// Dashboard SPA (web/). `npm run ui:dev` serves it with hot reload on :5173 and proxies the API, media and the
// live WebSocket to the dashboard server (npm run preview, :4321). `npm run ui:build` writes web/dist, which
// the server then serves itself.
import { defineConfig, type Plugin } from 'vite';
import vue from '@vitejs/plugin-vue';

const server = `http://127.0.0.1:${process.env.PREVIEW_PORT || 4321}`;

// Localhost only: `--host` on the command line would override server.host below, so refuse to start with it.
const LOCAL = ['127.0.0.1', 'localhost', '::1'];
const localOnly: Plugin = {
  name: 'local-only',
  configResolved(c) {
    for (const h of [c.server.host, c.preview.host]) {
      if (h && !LOCAL.includes(String(h))) throw new Error('This project only listens on localhost: start it without --host.');
    }
  },
};

export default defineConfig({
  root: 'web',
  plugins: [vue(), localOnly],
  build: { outDir: 'dist', emptyOutDir: true },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': server,
      '/media': server,
      '/ws': { target: server.replace('http', 'ws'), ws: true },
    },
  },
  preview: { host: '127.0.0.1' },
});
