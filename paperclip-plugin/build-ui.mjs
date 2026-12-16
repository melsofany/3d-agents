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

import { writeFileSync } from "node:fs";
// The host imports /_plugins/:id/ui/index.js and resolves the slot exportName
// (SettingsPage) as a named export, so index.js must re-export it by name.
writeFileSync(
  "dist/ui/index.js",
  'export { default as SettingsPage } from "./settings.js";\nexport { default } from "./settings.js";\n'
);
