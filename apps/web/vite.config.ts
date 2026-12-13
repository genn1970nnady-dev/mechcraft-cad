import { defineConfig } from "vite";

export default defineConfig({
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
