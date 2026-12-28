import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: path.resolve(__dirname, '../public/react-app'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        interviews: path.resolve(__dirname, 'src/entries/interviews.entry.jsx'),
        interviews_admin: path.resolve(__dirname, 'src/entries/interviews_admin.entry.jsx'),
        matchlist: path.resolve(__dirname, 'src/entries/matchlist.entry.jsx'),
        match_detail: path.resolve(__dirname, 'src/entries/match_detail.entry.jsx'),
        site_banner_admin: path.resolve(__dirname, 'src/entries/site_banner_admin.entry.jsx'),
        players: path.resolve(__dirname, 'src/entries/players.entry.jsx'),
        player_detail: path.resolve(__dirname, 'src/entries/player_detail.entry.jsx'),
        heroes: path.resolve(__dirname, 'src/entries/heroes.entry.jsx'),
        hero_detail: path.resolve(__dirname, 'src/entries/hero_detail.entry.jsx'),
        stats: path.resolve(__dirname, 'src/entries/stats.entry.jsx'),
        overlay: path.resolve(__dirname, 'src/entries/overlay.entry.jsx'),
        items: path.resolve(__dirname, 'src/entries/items.entry.jsx'),
        match_admin: path.resolve(__dirname, 'src/entries/match_admin.entry.jsx'),
        bracket_admin: path.resolve(__dirname, 'src/entries/bracket_admin.entry.jsx'),
        bracket_view: path.resolve(__dirname, 'src/entries/bracket_view.entry.jsx'),
        system_admin: path.resolve(__dirname, 'src/entries/system_admin.entry.jsx'),
      },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name].js',
        assetFileNames: 'assets/[name][extname]',
      },
    },
  },
  server: {
    fs: {
      allow: [__dirname, path.resolve(__dirname, '../localisation')],
    },
    proxy: {
      // The repo's public/ folder is served by Flask at /public (crests live at
      // /public/images/teamLogos), so dev builds need it proxied too.
      '/public': {
        target: 'http://127.0.0.1:5050',
        changeOrigin: true,
      },
      '/db': {
        target: 'http://127.0.0.1:5050',
        changeOrigin: true,
      },
      '/static': {
        target: 'http://127.0.0.1:5050',
        changeOrigin: true,
      },
      '/dlns': {
        target: 'http://127.0.0.1:5050',
        changeOrigin: true,
      },
      '/admin': {
        target: 'http://127.0.0.1:5050',
        changeOrigin: true,
      },
      '/auth': {
        target: 'http://127.0.0.1:5050',
        changeOrigin: true,
      },
      '/api/overlays': {
        target: 'http://127.0.0.1:5050',
        changeOrigin: true,
      },
      '/interviews': {
        target: 'http://127.0.0.1:5050',
        changeOrigin: true,
      },
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.{js,jsx}'],
  },
});

