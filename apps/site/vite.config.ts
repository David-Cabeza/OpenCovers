import { readFileSync } from "node:fs";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { type Plugin } from "vite";
import { defineConfig } from "vitest/config";
// @ts-expect-error -- plain script, shared with the build
import { applyShell, shellPages } from "./scripts/shell.mjs";
// @ts-expect-error -- plain script, shared with the tests
import { fillStory, storyPages } from "./scripts/story-html.mjs";
import demo from "./demo.json" with { type: "json" };
import faqs from "./src/faqs.json" with { type: "json" };
import { faqJsonLdScript } from "./src/faq-jsonld.ts";

// The build adds header and footer to the hand-written pages of public/; this does the same in development.
const story: Plugin = {
  name: "story-pages",
  transformIndexHtml: {
    order: "pre",
    handler(html, ctx) {
      const file = ctx.filename.slice(import.meta.dirname.length + 1).replaceAll(path.sep, "/");
      if (!storyPages.includes(file)) return html;
      const page = applyShell(fillStory(html), demo.url, file);
      return file === "estado/index.html" ? page.replace("</head>", () => `${faqJsonLdScript(faqs)}\n</head>`) : page;
    },
  },
};

const devShell: Plugin = {
  name: "dev-shell",
  apply: "serve",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const file = req.url?.split("?")[0].slice(1).replace(/(^|\/)$/, "$1index.html") ?? "";
      if (!shellPages.includes(file)) return next();
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(applyShell(readFileSync(path.resolve(import.meta.dirname, "public", file), "utf8"), "https://demo.opencovers.dev", file));
    });
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss(), devShell, story],
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "./src") },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test-setup.ts"],
    css: false,
  },
  build: {
    rollupOptions: {
      input: {
        main: path.resolve(import.meta.dirname, "index.html"),
        funciones: path.resolve(import.meta.dirname, "funciones/index.html"),
        desarrolladores: path.resolve(import.meta.dirname, "desarrolladores/index.html"),
        estado: path.resolve(import.meta.dirname, "estado/index.html"),
        roadmap: path.resolve(import.meta.dirname, "hoja-de-ruta/index.html"),
        brigada: path.resolve(import.meta.dirname, "brigada/index.html"),
        restaurantes: path.resolve(import.meta.dirname, "restaurantes/index.html"),
      },
    },
  },
  server: {
    port: 5174,
  },
});
