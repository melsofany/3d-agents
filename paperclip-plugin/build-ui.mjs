import { build } from "esbuild";

// The host loads one module per plugin: it fetches /_plugins/:id/ui/index.js,
// rewrites the bare specifiers (react, react-dom, @paperclipai/plugin-sdk/ui)
// to blob-URL shims, then imports it. A relative re-export cannot survive that
// rewrite, so the entry has to be a single self-contained file that exports the
// slot component by name.
await build({
  entryPoints: ["src/ui/settings.tsx"],
  outfile: "dist/ui/index.js",
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  jsx: "automatic",
  sourcemap: false,
  external: ["react", "react-dom", "react/jsx-runtime", "@paperclipai/plugin-sdk", "@paperclipai/plugin-sdk/ui"]
});
