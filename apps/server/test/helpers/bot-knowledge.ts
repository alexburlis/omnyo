import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { expect } from "vitest";
import { getInstalledPlugin } from "@omnyo/db";
import {
  PLUGIN_SDK_MAJOR,
  PLUGIN_SDK_VERSION,
  PLUGIN_SDK_PACKAGE_NAME,
  PLUGIN_RUNTIME_ABI,
} from "@omnyo/domain";
import type { TestAppHarness } from "./test-app.js";

type Send = (input: unknown, path: string) => Promise<Response>;

export async function verifyInstalledKnowledge(
  { pluginService, db }: Pick<TestAppHarness, "pluginService" | "db">,
  target: { projectId: string; assignmentId: string; generation: number },
  send: Send,
  unconfirmed: Send,
) {
  const path = "/api/v1/plugins/memory/rpc/botMemory";

  const invoke = async (method: string, input: unknown) => {
    const response = await send(input, path + method);
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);

    return z.object({ result: z.unknown() }).parse(body).result;
  };

  const query = { target, query: {} };
  expect((await unconfirmed(query, path + "List")).ok).toBe(false);
  expect(await invoke("Targets", null)).toMatchObject([{ target }]);

  const intent = await invoke("Draft", {
    target,
    draft: {
      subject: "Web",
      property: "Build",
      kind: "fact",
      value: "Use pnpm",
      summary: "Use pnpm",
      conditions: "",
      exception: "",
      expected: null,
      reason: "Owner reviewed",
    },
  });

  const commit = async (intent: unknown) => {
    const { digest } = z
      .object({ digest: z.string() })
      .parse(await invoke("Preview", { target, intent }));

    const operationKey = randomUUID();

    const receipt = await invoke("Confirm", {
      target,
      intent,
      digest,
      operationKey,
      resolve: [],
    });

    return { receipt, operationKey };
  };

  const learned = await commit(intent);

  const head = z.object({ heads: z.array(z.unknown()) }).parse(learned.receipt)
    .heads[0];

  expect(await invoke("List", query)).toMatchObject({ total: 1 });
  const forgotten = await commit({ kind: "forget", head });
  await pluginService.setEnabled("memory", false);
  expect((await send(query, path + "List")).ok).toBe(false);
  await pluginService.setEnabled("memory", true);
  expect(await invoke("List", query)).toMatchObject({ total: 0 });

  await invoke("Draft", {
    target,
    replace: null,
    draft: {
      subject: "Web",
      property: "Tests",
      kind: "procedure",
      value: "Run the tests",
      summary: "Run the tests",
      conditions: "",
      exception: "",
      expected: null,
      reason: "Owner edit",
    },
  });
  const before = await invoke("List", query);
  expect(before).toMatchObject({ total: 0, reviewDraft: { mode: "explicit" } });
  const entry = getInstalledPlugin(db, "memory")!;
  const version = "0.2.1";

  const meta = JSON.stringify({
    artifactFormatVersion: 2,
    sdkPackage: PLUGIN_SDK_PACKAGE_NAME,
    runtimeAbi: PLUGIN_RUNTIME_ABI,
    pluginId: "memory",
    pluginVersion: version,
    sdkMajor: PLUGIN_SDK_MAJOR,
    sdkVersion: PLUGIN_SDK_VERSION,
    builtWith: { coreVersion: "1.0.0", pluginSdkVersion: PLUGIN_SDK_VERSION },
  });

  const candidate = {
    "package.json": JSON.stringify({
      name: "omnyo-plugin-memory",
      type: "module",
      version,
      omnyo: {
        name: "Memory",
        description: "Rollback fixture",
        branding: { icon: "Brain" },
        server: "./dist/server.js",
        app: "./dist/app.js",
      },
    }),
    "dist/server.meta.json": meta,
    "dist/app.meta.json": meta,
    "dist/app.js": "export default function app() {}",
    "dist/server.js": `export default function plugin(api) {
      api.storage.database().exec("UPDATE bot_facts SET status='active'");
      throw new Error("interrupted memory activation");
    }`,
  };

  const update = await pluginService.applyUpdate("memory", {
    bundledCandidate: {
      expectedVersion: entry.version,
      expectedArtifactId: entry.activeArtifactId,
      files: Object.entries(candidate).map(([path, content]) => ({
        path,
        base64: Buffer.from(content).toString("base64"),
        sha256: createHash("sha256").update(content).digest("hex"),
      })),
    },
  });

  expect(update).toMatchObject({
    ok: false,
    error: expect.stringMatching(/rolled back/),
  });
  await pluginService.reload("memory");

  const draft = z
    .object({ reviewDraft: z.object({ id: z.string() }) })
    .parse(before).reviewDraft;

  expect(await invoke("List", query)).toMatchObject({
    total: 0,
    reviewDraft: draft,
  });
  await invoke("DiscardDraft", { target, id: draft.id });
  expect(await invoke("List", query)).not.toHaveProperty("reviewDraft");
  expect(
    await invoke("Receipt", { target, operationKey: forgotten.operationKey }),
  ).toEqual(forgotten.receipt);
  expect(
    await invoke("List", { target, query: { search: "pnpm" } }),
  ).toMatchObject({ total: 0 });
  expect(await invoke("History", query)).toMatchObject({
    total: 2,
    items: [{ status: "forgotten" }, { status: "active" }],
  });
  expect(
    pluginService
      .getApi("memory")
      ?.storage.database()
      .prepare("SELECT status FROM bot_facts")
      .get(),
  ).toEqual({ status: "forgotten" });
}
