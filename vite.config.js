import { defineConfig } from 'vite';

/**
 * Базовая конфигурация Vite для Aero Calendar.
 * base: './' — относительные пути к ассетам, чтобы сборку можно было
 * упаковать в APK/WebView без переписывания ссылок.
 */
export default defineConfig({
  base: './',
  server: {
    host: true,
    port: 5173,
  },
  preview: {
    host: true,
    port: 4173,
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    target: 'es2019',
    sourcemap: false,
  },
});
