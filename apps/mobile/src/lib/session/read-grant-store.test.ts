import { expect, it } from "vitest";
import { createReadGrantStore } from "./read-grant-store";
import { createMemorySecureStorage } from "../profiles/secure-storage";

const grant = {
  serverOrigin: "https://paired.test",
  serverIdentity: "profile",
  memberId: "owner",
  runtimeId: "runtime",
  projectIds: ["project"],
  threadIds: Array.from({ length: 300 }, (_, i) => `thread-${i}`),
  issuedAt: 100,
  expiresAt: 200,
};

it("stores a bounded ACL in protected chunks and rejects changed enrollment or expired grants", async () => {
  const memory = createMemorySecureStorage();
  const store = createReadGrantStore(memory);
  await store.write("profile", "credential-hash", grant);
  expect(memory.entries.size).toBeGreaterThan(2);
  expect(await store.read("profile", "credential-hash", 150)).toEqual(grant);
  expect(await store.read("profile", "new-credential", 150)).toBeNull();
  expect(await store.read("profile", "credential-hash", 200)).toBeNull();
  await store.clear("profile");
  expect(memory.entries.size).toBe(0);
});

it("keeps previous complete grant when a new chunk write fails", async () => {
  const memory = createMemorySecureStorage();

  const store = createReadGrantStore(memory);
  await store.write("profile", "fingerprint", grant);
  const write = memory.setItem;
  let fail = true;
  memory.setItem = async (k, v) => {
    if (fail && k.includes(".b.")) {
      fail = false;
      throw new Error("write failed");
    }

    await write(k, v);
  };

  await expect(
    store.write("profile", "fingerprint", { ...grant, memberId: "new" }),
  ).rejects.toThrow("write failed");
  expect(await store.read("profile", "fingerprint", 150)).toEqual(grant);
});
