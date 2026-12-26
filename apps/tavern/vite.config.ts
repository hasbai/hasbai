import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';
import { defineConfig } from "vitest/config";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
function offlineShell(): Plugin {
  return {
    name: 'tavern-offline-shell',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const files = ['logo.svg', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
      const template = readFileSync('src/sw.js', 'utf8');
      const hash = createHash('sha256').update(template);
      for (const path of files) hash.update(readFileSync('public/' + path));
      for (const asset of Object.values(bundle)) {
        files.push(asset.fileName);
        hash.update(asset.type === 'chunk' ? asset.code : asset.source);
      }
      const paths = JSON.stringify(files.map(file => '/' + file));
      const version = hash.update(paths).digest('hex');
      const source = template.replace('__VERSION__', JSON.stringify(version)).replace('__FILES__', paths);
      this.emitFile({type: 'asset', fileName: 'sw.js', source});
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [tailwindcss(), svelte(), offlineShell()],
  server: { proxy: { '/api/sync': 'http://127.0.0.1:8787' } },
  resolve: { conditions: ["browser"] },
  build:
    mode === "e2e"
      ? {
          outDir: "dist-e2e",
          rollupOptions: {
            input: ["./index.html", "./e2e/index.html"].map(path => fileURLToPath(new URL(path, import.meta.url))),
          },
        }
      : undefined,
  test: {
    include: ["worker/**/*.test.ts", "shared/**/*.test.ts"],
    environment: "node",
    server: { deps: { inline: ["agents"] } },
  },
}));
