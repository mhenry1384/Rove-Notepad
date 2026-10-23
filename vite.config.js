import { defineConfig } from "vite";

export default defineConfig({
  root: "src",
  base: "./",
  clearScreen: false,
  server: {
    host: "127.0.0.1",
    port: 5847,
    strictPort: true,
  },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
  },
});