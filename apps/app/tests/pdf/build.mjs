import { build } from "vite";
import tailwind from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

export async function buildFixture() {
  const root = fileURLToPath(new URL("../../", import.meta.url));

  const result = await build({
    root,
    configFile: false,
    logLevel: "error",
    plugins: [react(), tailwind()],
    resolve: { alias: { "@": resolve(root, "src") }, conditions: ["source"] },
    worker: { format: "es" },
    build: {
      write: false,
      rolldownOptions: { input: resolve(root, "tests/pdf/index.html") },
    },
  });

  return new Map(
    result.output.map((item) => [
      "/" + item.fileName,
      item.type === "chunk" ? item.code : item.source,
    ]),
  );
}
