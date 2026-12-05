import mdx from "@mdx-js/rollup";
import remarkGfm from "remark-gfm";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [{ enforce: "pre", ...mdx({ remarkPlugins: [remarkGfm] }) }, react({ include: /\.(mdx|tsx|ts)$/ }), tailwindcss()],
  resolve: { alias: [{ find: /^@\//, replacement: fileURLToPath(new URL("./src/", import.meta.url)) }] },
  build: {
    target: "es2022",
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/viem") || id.includes("node_modules/wagmi") || id.includes("@wagmi")) return "chain";
          if (id.includes("node_modules/cobe")) return "globe";
          if (id.includes("packages/abi/src/generated")) return "abi";
        },
      },
    },
  },
});
