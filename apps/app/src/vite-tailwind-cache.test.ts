import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { build } from "vite";
import { expect, it } from "vitest";
import { cachedTailwind } from "../vite-tailwind-cache";

const workspace = fileURLToPath(new URL("../../../", import.meta.url));

it("reuses exact Tailwind CSS output and invalidates on candidate, new file, or CSS edits", async () => {
  const temporary = resolve(workspace, ".tmp");
  await mkdir(temporary, { recursive: true });
  const root = await mkdtemp(resolve(temporary, "tailwind-cache-test-"));
  const cacheDir = resolve(root, "tw-cache");

  async function buildOnce() {
    const result = await build({
      root,
      configFile: false,
      logLevel: "silent",
      plugins: [cachedTailwind(tailwindcss(), cacheDir)],
      build: {
        outDir: "dist",
        emptyOutDir: true,
        minify: true,
      },
    });

    if (Array.isArray(result) || !("output" in result)) {
      throw new Error("Expected single build output");
    }

    const cssAsset = result.output.find(
      (item) => item.type === "asset" && item.fileName.endsWith(".css"),
    );

    if (!cssAsset || cssAsset.type !== "asset") {
      throw new Error("Expected emitted CSS asset");
    }

    return String(cssAsset.source);
  }

  try {
    await mkdir(resolve(root, "src"), { recursive: true });
    await writeFile(
      resolve(root, "index.html"),
      '<script type="module" src="/src/main.js"></script>',
    );
    await writeFile(
      resolve(root, "src/app.css"),
      '@import "tailwindcss";\n@source "./";\n',
    );
    await writeFile(
      resolve(root, "src/main.js"),
      'import "./app.css"; export const cls = "flex p-2";',
    );

    const coldCss = await buildOnce();
    expect(coldCss).toContain(".flex");
    expect(coldCss).toContain(".p-2");
    expect(coldCss).not.toContain(".mt-9");

    const warmCss = await buildOnce();
    expect(warmCss).toBe(coldCss);

    await writeFile(
      resolve(root, "src/main.js"),
      'import "./app.css"; export const cls = "flex p-2 mt-9";',
    );
    const updatedCss = await buildOnce();
    expect(updatedCss).toContain(".mt-9");

    await writeFile(
      resolve(root, "src/extra.tsx"),
      "export const Extra = () => '<div class=\"bg-red-500\">';",
    );
    const withNewFileCss = await buildOnce();
    expect(withNewFileCss).toContain("bg-red-500");

    await writeFile(
      resolve(root, "src/app.css"),
      '@import "tailwindcss";\n@source "./";\n.custom-marker{color:red}\n',
    );
    const editedCssFile = await buildOnce();
    expect(editedCssFile).toContain("custom-marker");

    const metaDir = resolve(cacheDir, "meta");
    const metaFiles = await readdir(metaDir);

    for (const file of metaFiles) {
      await writeFile(resolve(metaDir, file), "{corrupt");
    }

    const repairedCss = await buildOnce();
    expect(repairedCss).toBe(editedCssFile);

    const cachedCssFiles = await readdir(resolve(cacheDir, "css"));
    expect(cachedCssFiles.length).toBeGreaterThan(0);
    await expect(
      readFile(resolve(cacheDir, "css", cachedCssFiles[0]!), "utf8"),
    ).resolves.toBeTruthy();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

it("keeps story and unused container breakpoints out of the app stylesheet", async () => {
  const root = resolve(workspace, "apps/app");
  const html = await readFile(resolve(root, "index.html"), "utf8");
  const entry = html.match(/<link rel="stylesheet" href="\/(.*?)"/u)?.[1];

  if (!entry) throw new Error("Missing startup stylesheet");

  const result = await build({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: [tailwindcss()],
    resolve: { alias: { "@": resolve(root, "src") } },
    build: { write: false, rollupOptions: { input: resolve(root, entry) } },
  });

  if (Array.isArray(result) || !("output" in result)) {
    throw new Error("Expected single build output");
  }

  const css = result.output
    .flatMap((item) =>
      item.type === "asset" && item.fileName.endsWith(".css")
        ? [String(item.source)]
        : [],
    )
    .join("\n");

  expect(css.includes("container-type:inline-size")).toBe(true);
  expect(css.includes(".container{")).toBe(false);
  expect(css.includes("--story-doc-width")).toBe(false);
}, 30_000);
