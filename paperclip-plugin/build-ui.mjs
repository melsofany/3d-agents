import { build } from "esbuild";
await build({
  entryPoints: ["src/ui/settings.tsx"],
  outdir: "dist/ui",
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  jsx: "automatic",
  sourcemap: false,
  external: ["react", "react-dom", "react/jsx-runtime", "@paperclipai/plugin-sdk", "@paperclipai/plugin-sdk/ui"]
});
