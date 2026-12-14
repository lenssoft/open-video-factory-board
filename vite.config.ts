// Dashboard SPA (web/). `npm run ui:dev` serves it with hot reload on :5173 and proxies the API, media and the
// live WebSocket to the dashboard server (npm run preview, :4321). `npm run ui:build` writes web/dist, which
// the server then serves itself.
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

const server = `http://localhost:${process.env.PREVIEW_PORT || 4321}`;

export default defineConfig({
  root: 'web',
  plugins: [vue()],
  build: { outDir: 'dist', emptyOutDir: true },
  server: {
    port: 5173,
    proxy: {
      '/api': server,
      '/media': server,
      '/ws': { target: server.replace('http', 'ws'), ws: true },
    },
  },
});
