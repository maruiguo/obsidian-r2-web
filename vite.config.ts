import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { viteStaticCopy } from "vite-plugin-static-copy";

export default defineConfig({
  plugins: [
    // Self-host Vditor's lazily-loaded subresources (lute, highlight.js, katex,
    // content themes, i18n...). Vditor builds URLs as `${cdn}/dist/...`, so
    // copying node_modules/vditor/dist to <out>/vditor/dist and setting
    // cdn: "/vditor" in the editor options keeps everything same-origin.
    viteStaticCopy({
      targets: [{ src: "node_modules/vditor/dist", dest: "vditor" }],
    }),
    VitePWA({
      registerType: "autoUpdate",
      manifest: {
        name: "Vault",
        short_name: "Vault",
        description: "个人 Obsidian 仓库网页编辑器",
        display: "standalone",
        start_url: "/",
        scope: "/",
        theme_color: "#1e1e2e",
        background_color: "#1e1e2e",
        icons: [
          { src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
        ],
      },
      workbox: {
        // App shell + the Vditor subresources needed to edit offline,
        // including mermaid (explicitly supported, ~3.5MB, precached so it
        // works on first offline use). Other heavy optional renderers
        // (echarts/mathjax/...) are runtime cached on first use.
        globPatterns: [
          "**/*.{js,css,html,svg,ico,png,woff2}",
          "vditor/dist/js/lute/*.js",
          "vditor/dist/js/i18n/*.js",
          "vditor/dist/js/highlight.js/highlight.min.js",
          "vditor/dist/js/mermaid/mermaid.min.js",
          "vditor/dist/css/**/*.css",
          "vditor/dist/js/highlight.js/styles/*.css",
        ],
        globIgnores: [
          "vditor/dist/index.js",
          "vditor/dist/method.js",
          "vditor/dist/js/echarts/**",
          "vditor/dist/js/mathjax/**",
          "vditor/dist/js/graphviz/**",
          "vditor/dist/js/markmap/**",
          "vditor/dist/js/abcjs/**",
          "vditor/dist/js/smiles-drawer/**",
          "vditor/dist/js/flowchart.js/**",
          "vditor/dist/js/wavedrom/**",
          "vditor/dist/js/plantuml/**",
          "vditor/dist/js/katex/**",
        ],
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.startsWith("/api/"),
            handler: "NetworkOnly",
          },
          {
            urlPattern: ({ url }) => url.pathname.startsWith("/vditor/"),
            handler: "CacheFirst",
            options: {
              cacheName: "vditor-assets",
              expiration: { maxEntries: 200, maxAgeSeconds: 60 * 60 * 24 * 90 },
            },
          },
        ],
      },
    }),
  ],
});
