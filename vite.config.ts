import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

// Project root (the folder this config lives in).
const projectRoot = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root: "src",
  // Keep reading .env / .env.local from the project root, not src/.
  envDir: projectRoot,
  build: {
    outDir: fileURLToPath(new URL("./dist", import.meta.url)),
    emptyOutDir: true,
  },
  plugins: [tailwindcss()],
});
