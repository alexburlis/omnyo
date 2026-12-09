import assert from "node:assert/strict";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  publicationReceiptPath,
  writePublicationReceipt,
} from "../packages/process-utils/src/publication-receipts.mjs";
import {
  applyDesktopPublicationRetention,
  planDesktopPublicationRetention,
  withPublicationReceiptLock,
} from "../packages/process-utils/src/publication-retention.mjs";
import { createHash } from "node:crypto";

async function fixture(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "publication-receipts-")),
  );

  t.after(() => rm(root, { recursive: true, force: true }));

  const receipt = {
    id: "job-1",
    sourceCommit: "a".repeat(40),
    version: "1.0.1",
    status: "running",
    owner: { pid: process.pid },
  };

  return { root, receipt };
}

test("durable receipts are compact, identity bound and outside disposable builds", async (t) => {
  const { root, receipt } = await fixture(t);
  const build = join(root, "build");
  const channel = join(root, "channel");
  await mkdir(build);
  const path = await writePublicationReceipt(channel, receipt);
  await writeFile(join(build, "receipt.json"), JSON.stringify(receipt));

  const complete = {
    ...receipt,
    status: "complete",
    owner: null,
    completedAt: new Date().toISOString(),
  };

  await writePublicationReceipt(channel, complete);
  await rm(build, { recursive: true });
  assert.equal(JSON.parse(await readFile(path, "utf8")).status, "complete");
  await writePublicationReceipt(channel, receipt);
  assert.equal(JSON.parse(await readFile(path, "utf8")).status, "running");
  await writePublicationReceipt(channel, {
    ...receipt,
    status: "reconciled",
    owner: null,
  });
  assert.equal(JSON.parse(await readFile(path, "utf8")).status, "reconciled");
  assert.notEqual(
    publicationReceiptPath(channel, receipt),
    publicationReceiptPath(channel, {
      ...receipt,
      sourceCommit: "b".repeat(40),
    }),
  );
  await assert.rejects(
    writePublicationReceipt(channel, { ...receipt, version: "2.0.0" }),
    /identity conflicts/u,
  );
});

test("invalid identity, fabricated completion and conflicting existing data are refused", async (t) => {
  const { root, receipt } = await fixture(t);

  for (const id of ["../escape", ".", "..", "a/b", "", "a".repeat(201)])
    assert.throws(
      () => publicationReceiptPath(root, { ...receipt, id }),
      /identity/u,
    );
  await assert.rejects(
    writePublicationReceipt(root, { ...receipt, status: "complete" }),
    /state/u,
  );
  const path = publicationReceiptPath(root, receipt);
  await mkdir(join(root, ".publisher-receipts"));
  await writeFile(path, JSON.stringify({ ...receipt, kind: "foreign" }));
  await assert.rejects(
    writePublicationReceipt(root, receipt),
    /identity conflicts/u,
  );
  assert.equal(JSON.parse(await readFile(path, "utf8")).kind, "foreign");
});

test("directory, leaf symlinks and hardlinked receipt files cannot redirect writes", async (t) => {
  const { root, receipt } = await fixture(t);
  const outside = join(root, "outside");
  const channel = join(root, "channel");
  await mkdir(outside);
  await symlink(outside, channel);
  await assert.rejects(writePublicationReceipt(channel, receipt), /physical/u);
  await rm(channel);
  await mkdir(channel);
  await symlink(outside, join(channel, ".publisher-receipts"));
  await assert.rejects(writePublicationReceipt(channel, receipt), /physical/u);
  await rm(join(channel, ".publisher-receipts"));
  await mkdir(join(channel, ".publisher-receipts"));
  const target = join(outside, "keeper");
  await writeFile(target, "keeper");
  await symlink(target, publicationReceiptPath(channel, receipt));
  await assert.rejects(writePublicationReceipt(channel, receipt));
  assert.equal(await readFile(target, "utf8"), "keeper");
  await rm(publicationReceiptPath(channel, receipt));
  await link(target, publicationReceiptPath(channel, receipt));
  await assert.rejects(
    writePublicationReceipt(channel, receipt),
    /regular file/u,
  );
  assert.equal(await readFile(target, "utf8"), "keeper");
});

test("interrupted journal writes cannot publish completion or leave resumed work collectible", async (t) => {
  const { root, receipt } = await fixture(t);
  const path = await writePublicationReceipt(root, receipt);

  const completed = {
    ...receipt,
    status: "complete",
    owner: null,
    completedAt: new Date().toISOString(),
  };

  const interrupted = async () => {
    throw new Error("journal interrupted");
  };

  await assert.rejects(
    writePublicationReceipt(root, completed, { writePrimary: interrupted }),
    /journal interrupted/u,
  );
  assert.equal(JSON.parse(await readFile(path, "utf8")).status, "running");
  await writePublicationReceipt(root, completed);
  await assert.rejects(
    writePublicationReceipt(root, receipt, { writePrimary: interrupted }),
    /journal interrupted/u,
  );
  assert.equal(JSON.parse(await readFile(path, "utf8")).status, "running");
});

test("concurrent identity conflicts have one winner and preserve that record", async (t) => {
  const { root, receipt } = await fixture(t);

  const results = await Promise.allSettled([
    writePublicationReceipt(root, receipt),
    writePublicationReceipt(root, { ...receipt, version: "2.0.0" }),
  ]);

  assert.equal(
    results.filter((result) => result.status === "fulfilled").length,
    1,
  );
  assert.equal(
    results.filter((result) => result.status === "rejected").length,
    1,
  );
  assert.match(
    results.find((result) => result.status === "rejected").reason.message,
    /identity conflicts/u,
  );

  const recorded = JSON.parse(
    await readFile(publicationReceiptPath(root, receipt), "utf8"),
  );

  assert.ok(["1.0.1", "2.0.0"].includes(recorded.version));
});

test("retry ignores an abandoned atomic-write temporary without promoting its claim", async (t) => {
  const { root, receipt } = await fixture(t);
  await mkdir(join(root, ".publisher-receipts"));
  const path = publicationReceiptPath(root, receipt);
  const abandoned = path + ".pending-crashed";
  await writeFile(abandoned, '{"status":"complete"');
  await writePublicationReceipt(root, receipt);
  assert.equal(JSON.parse(await readFile(path, "utf8")).status, "running");
  assert.equal(await readFile(abandoned, "utf8"), '{"status":"complete"');
});

test("a receipt writer waits beyond the report timeout for destructive receipt ownership", async (t) => {
  const { root, receipt } = await fixture(t);
  await writePublicationReceipt(root, receipt);
  let pending;
  let settled = false;
  await withPublicationReceiptLock(root, async () => {
    pending = writePublicationReceipt(root, receipt).finally(() => {
      settled = true;
    });
    await new Promise((done) => setTimeout(done, 2100));
    assert.equal(settled, false);
  });
  await pending;
});

test("first-use destructive ownership locks the same store the first writer creates", async (t) => {
  const { root, receipt } = await fixture(t);
  let enter;
  let release;

  const entered = new Promise((done) => {
    enter = done;
  });

  const gate = new Promise((done) => {
    release = done;
  });

  const deletion = withPublicationReceiptLock(root, async () => {
    enter();
    await gate;
  });

  await entered;
  let settled = false;

  let writer;

  try {
    assert.equal(
      (
        await lstat(join(root, ".publisher-receipts", ".publication-lock"))
      ).isDirectory(),
      true,
    );
    writer = writePublicationReceipt(root, receipt).finally(() => {
      settled = true;
    });
    await new Promise((done) => setTimeout(done, 40));
    assert.equal(
      settled,
      false,
      "first writer must wait for first destructive owner",
    );
  } finally {
    release();
    await deletion;
    await writer;
  }
});

test("an empty desktop removal plan leaves legacy receipt storage absent", async (t) => {
  const { root, receipt } = await fixture(t);
  const bytes = Buffer.from("installer");
  await mkdir(join(root, receipt.sourceCommit, "windows"), { recursive: true });
  await writeFile(
    join(root, receipt.sourceCommit, "windows", "installer.exe"),
    bytes,
  );
  await writeFile(
    join(root, "approved.json"),
    JSON.stringify({
      schema: 1,
      approved: true,
      channel: "latest",
      sourceCommit: receipt.sourceCommit,
      files: [
        {
          platform: "windows",
          name: "installer.exe",
          size: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        },
      ],
    }),
  );
  const plan = await planDesktopPublicationRetention(root);
  assert.deepEqual(plan.remove, []);
  await applyDesktopPublicationRetention(plan);
  await assert.rejects(lstat(join(root, ".publisher-receipts")), {
    code: "ENOENT",
  });
});
