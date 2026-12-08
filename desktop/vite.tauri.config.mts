import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";

// The Tauri build of the same renderer. Only the entry script differs: the
// bridge installs window.luma before the renderer is imported.
export default defineConfig({
  base: "./",
  server: { port: 5173, strictPort: true },
  build: { outDir: "dist-tauri", emptyOutDir: true },
  plugins: [
    tailwindcss(),
    {
      name: "luma-tauri-entry",
      transformIndexHtml: {
        order: "pre",
        handler(html: string) {
          const entry = '"/src/renderer.tsx"';
          if (!html.includes(entry)) throw new Error("index.html no longer loads /src/renderer.tsx.");
          return html.replace(entry, '"/src/bridge/entry.ts"');
        },
      },
    },
  ],
});
