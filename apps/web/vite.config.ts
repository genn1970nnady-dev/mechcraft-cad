import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  // OCCT (opencascade.js): wasm-модуль должен попадать в ассеты сборки.
  assetsInclude: ["**/*.wasm"],
  build: {
    // Инициализация OCCT использует top-level await в main.ts.
    target: "es2022"
  },
  optimizeDeps: {
    // Пакет с65 МБ wasm не предкомпилируем — Vite обрабатывает его напрямую.
    exclude: ["opencascade.js"]
  },
  server: {
    host: true,
    // Песочница Arena проксирует превью под собственным доменом.
    allowedHosts: true
  },
  preview: {
    host: true,
    allowedHosts: true
  }
});
