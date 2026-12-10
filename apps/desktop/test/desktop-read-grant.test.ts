import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDesktopReadGrant } from "../src/desktop-read-grant.js";
import type { NativeReadGrantResult } from "@omnyo/server-contract/native-read-grant";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "omnyo-grant-test-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const grant = {
  serverOrigin: "https://enrolled.example",
  serverIdentity: "server",
  runtimeId: "runtime",
  memberId: "member",
  projectIds: ["project"],
  threadIds: ["chat"],
  issuedAt: 100,
  expiresAt: 1000,
};

const encryption = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) =>
    Buffer.from([...Buffer.from(value)].map((byte) => byte ^ 0x55)),
  decryptString: (bytes: Buffer) =>
    Buffer.from([...bytes].map((byte) => byte ^ 0x55)).toString(),
};

function create(now = () => 101) {
  return createDesktopReadGrant({
    userDataPath: root,
    encryption,
    canProtect: () => true,
    now,
  });
}

it("reads the previously authorized record without network in a fresh native process", async () => {
  const issue = vi.fn(async (): Promise<NativeReadGrantResult> => ({
    kind: "authorized",
    grant,
  }));

  expect(await create().refresh("credential-A", issue)).toEqual(grant);
  expect(
    (await readFile(join(root, "chat-read-grant.bin"))).includes(
      Buffer.from("credential-A"),
    ),
  ).toBe(false);
  const reopened = create();
  expect(await reopened.get("credential-B")).toBeNull();
  expect(await reopened.get("credential-A")).toEqual(grant);
  expect(
    await reopened.refresh("credential-A", async () => ({
      kind: "unavailable",
    })),
  ).toEqual(grant);
  expect(issue).toHaveBeenCalledTimes(1);
  expect(await create(() => 1000).get("credential-A")).toBeNull();
  expect(await reopened.get("credential-A")).toBeNull();
});

it("invalidates visible native readers when a refreshed grant removes authorized content", async () => {
  const onNarrowed = vi.fn();
  const store = createDesktopReadGrant({
    userDataPath: root,
    encryption,
    canProtect: () => true,
    now: () => 101,
    onNarrowed,
  });
  await store.refresh("credential", async () => ({
    kind: "authorized",
    grant,
  }));
  const expanded = { ...grant, threadIds: ["chat", "second"] };
  await store.refresh("credential", async () => ({
    kind: "authorized",
    grant: expanded,
  }));
  expect(onNarrowed).not.toHaveBeenCalled();
  await store.refresh("credential", async () => ({
    kind: "authorized",
    grant,
  }));
  expect(onNarrowed).toHaveBeenCalledOnce();
  expect(await store.get("credential")).toEqual(grant);
});

it("does not put a valid disk read behind a hanging authorization refresh", async () => {
  const store = create();
  await store.refresh("credential", async () => ({
    kind: "authorized",
    grant,
  }));
  const read = store.get("credential");
  let finish!: (value: NativeReadGrantResult) => void;

  const refresh = store.refresh(
    "credential",
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );

  expect(await read).toEqual(grant);
  expect(await store.get("credential")).toEqual(grant);
  finish({ kind: "unavailable" });
  expect(await refresh).toEqual(grant);
});

it("cannot resurrect a grant if the user signs out while the refresh is pending", async () => {
  const store = create();
  let resolve!: (value: NativeReadGrantResult) => void;

  const delayed = new Promise<NativeReadGrantResult>((done) => {
    resolve = done;
  });

  const pending = store.refresh("credential", () => delayed);
  await store.clear();
  resolve({ kind: "authorized", grant });
  expect(await pending).toBeNull();
  expect(await create().get("credential")).toBeNull();
});

it("clears a confirmed revocation immediately and refuses storage without native protection", async () => {
  const store = create();
  await store.refresh("credential", async () => ({
    kind: "authorized",
    grant,
  }));
  await store.refresh("credential", async () => ({ kind: "revoked" }));
  expect(await create().get("credential")).toBeNull();
  const issue = vi.fn();

  const unavailable = createDesktopReadGrant({
    userDataPath: root,
    encryption,
    canProtect: () => false,
  });

  expect(await unavailable.refresh("credential", issue)).toBeNull();
  expect(issue).not.toHaveBeenCalled();
});
