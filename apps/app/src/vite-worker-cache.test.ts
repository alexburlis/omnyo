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
import { build } from "vite";
import { expect, it } from "vitest";
import { cachedWorkerBundles } from "../vite-worker-cache";

const workspace = fileURLToPath(new URL("../../../../", import.meta.url));

it("caches worker builds including sourcemaps and invalidates when worker deps change", async () => {
  const temporary = resolve(workspace, ".tmp");
  await mkdir(temporary, { recursive: true });
  const root = await mkdtemp(resolve(temporary, "worker-cache-test-"));
  const cacheDir = resolve(root, "cache");
  let workerBuildCount = 0;

  async function runBuild(outDir: string) {
    await build({
      root,
      base: "/",
      configFile: false,
      logLevel: "silent",
      plugins: [
        cachedWorkerBundles(cacheDir),
        {
          name: "probe-worker-emits",
          generateBundle(_opts, bundle) {
            for (const name of Object.keys(bundle)) {
              if (
                name.includes("sample.worker-debugid-v1-") &&
                name.endsWith(".js")
              ) {
                workerBuildCount += 1;
              }
            }
          },
        },
      ],
      worker: {
        rolldownOptions: {
          output: {
            entryFileNames: "assets/[name]-debugid-v1-[hash].js",
          },
        },
      },
      build: {
        outDir,
        emptyOutDir: true,
        sourcemap: "hidden",
        minify: true,
      },
    });

    const assetsDir = resolve(root, outDir, "assets");
    const files = (await readdir(assetsDir)).sort();
    const contents = new Map<string, string>();

    for (const file of files) {
      contents.set(file, await readFile(resolve(assetsDir, file), "utf8"));
    }

    return { files, contents };
  }

  try {
    await mkdir(resolve(root, "src"), { recursive: true });
    await writeFile(
      resolve(root, "index.html"),
      '<script type="module" src="/src/main.ts"></script>',
    );
    await writeFile(
      resolve(root, "src/dep.ts"),
      'export const WORKER_VALUE = "alpha";',
    );
    await writeFile(
      resolve(root, "src/sample.worker.ts"),
      'import { WORKER_VALUE } from "./dep"; postMessage(WORKER_VALUE); void import("node:module").then(mod => postMessage(mod.createRequire));',
    );
    await writeFile(
      resolve(root, "src/main.ts"),
      'import workerUrl from "./sample.worker.ts?worker&url"; (globalThis as Record<string, unknown>).workerUrl = workerUrl;',
    );

    const cold = await runBuild("dist-cold");
    expect(workerBuildCount).toBe(1);

    const workerJs = cold.files.find((file) =>
      /^sample\.worker-debugid-v1-[\w-]+\.js$/.test(file),
    );

    const workerMap = cold.files.find((file) =>
      /^sample\.worker-debugid-v1-[\w-]+\.js\.map$/.test(file),
    );

    expect(workerJs).toBeDefined();
    expect(workerMap).toBeDefined();
    expect(cold.contents.get(workerJs!)).toContain("alpha");
    const chunk = cold.files.find((file) => /^worker-[\w-]+\.js$/.test(file));
    expect(chunk).toBeDefined();
    expect(cold.contents.get(workerJs!)).toContain(`./${chunk}`);
    expect(
      cold.files.every((file) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(file)),
    ).toBe(true);

    const mainJs = cold.files.find((file) => /^index-[\w-]+\.js$/.test(file));
    expect(cold.contents.get(mainJs!)).toContain(`/assets/${workerJs}`);

    const warm = await runBuild("dist-warm");
    expect(warm.files).toEqual(cold.files);
    expect(warm.contents.get(workerJs!)).toBe(cold.contents.get(workerJs!));
    expect(warm.contents.get(workerMap!)).toBe(cold.contents.get(workerMap!));

    await writeFile(
      resolve(root, "src/dep.ts"),
      'export const WORKER_VALUE = "beta-updated";',
    );
    const invalidated = await runBuild("dist-invalidated");

    const updatedWorkerJs = invalidated.files.find((file) =>
      /^sample\.worker-debugid-v1-[\w-]+\.js$/.test(file),
    );

    expect(updatedWorkerJs).toBeDefined();
    expect(updatedWorkerJs).not.toBe(workerJs);
    expect(invalidated.contents.get(updatedWorkerJs!)).toContain(
      "beta-updated",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
