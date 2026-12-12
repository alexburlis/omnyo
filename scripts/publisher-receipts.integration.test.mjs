import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import {
  applyDesktopPublicationRetention,
  planDesktopPublicationRetention,
  withPublicationLock,
  withPublicationReceiptLock,
} from "../packages/process-utils/src/publication-retention.mjs";
import { writePublicationReceipt } from "../packages/process-utils/src/publication-receipts.mjs";

const publisher = process.env.OMNYO_PRIVATE_PUBLISHER_ROOT;

test(
  "the actual private publisher preserves completion after build deletion and invalidates it on resume",
  { skip: !publisher },
  async (t) => {
    const { publishDesktopFeeds } = await import(
      pathToFileURL(join(publisher, "scripts/private-ship-coordinator.mjs"))
    );

    const common = await import(
      pathToFileURL(join(publisher, "scripts/private-ship-common.mjs"))
    );

    const root = await realpath(
      await mkdtemp(join(tmpdir(), "publisher-receipts-")),
    );

    t.after(() => rm(root, { recursive: true, force: true }));
    const channel = join(root, "private-updates", "latest");

    const server = createServer(async (req, res) => {
      try {
        const manifest = JSON.parse(
          await readFile(join(channel, "approved.json"), "utf8"),
        );

        const file = manifest.files.find(
          (item) => req.url === "/private-updates/latest/macos/" + item.name,
        );

        if (!file) return res.writeHead(404).end();
        res.end(
          await readFile(
            join(channel, manifest.sourceCommit, "macos", file.name),
          ),
        );
      } catch {
        res.writeHead(500).end();
      }
    });

    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    t.after(() => new Promise((done) => server.close(done)));
    const publications = [];

    for (const [index, letter] of ["a", "b", "c"].entries()) {
      const job = {
        id: "job-" + letter,
        sourceCommit: letter.repeat(40),
        version: "1.0." + (index + 2),
        protocolVersion: 50,
        channel: "latest",
        desktopPlatforms: ["macos"],
        releaseDirectory: join(root, "build-" + letter),
        config: { coordinator: { dataDirectory: root } },
      };

      const results = join(job.releaseDirectory, "results");
      await mkdir(results, { recursive: true });
      const feedFiles = [];

      for (const [name, bytes] of [
        ["latest-mac.yml", Buffer.from("version: " + job.version + "\n")],
        ["omnyo-" + job.version + ".zip", Buffer.from("archive-" + letter)],
      ]) {
        const path = join(results, name);
        await writeFile(path, bytes);
        feedFiles.push({
          name,
          path,
          platform: "macos",
          bytes: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        });
      }

      await common.writeResult(join(results, "native-build.json"), {
        ...job,
        status: "complete",
        feedFiles,
      });

      const receipt = {
        schema: 1,
        id: job.id,
        sourceCommit: job.sourceCommit,
        version: job.version,
        status: "running",
        owner: { pid: process.pid },
      };

      const receiptPath = join(job.releaseDirectory, "receipt.json");
      await common.writeResult(receiptPath, receipt);

      const context = {
        job,
        live: { data: root, runtime: { version: "1.0.1" } },
        coordinator: { origin: "http://127.0.0.1:" + server.address().port },
      };

      await publishDesktopFeeds(context);

      const marker = JSON.parse(
        await readFile(
          join(channel, job.sourceCommit, ".publication.json"),
          "utf8",
        ),
      );

      assert.ok(
        marker.receiptPath.startsWith(
          join(channel, ".publisher-receipts") + "/",
        ),
        "producer must bind durable completion outside build output",
      );

      const completed = {
        ...receipt,
        status: "complete",
        owner: null,
        completedAt: new Date().toISOString(),
      };

      if (index > 0)
        await common.writeReleaseReceipt(job, receiptPath, completed);
      publications.push({ job, receiptPath, receipt, completed, marker });
    }

    const first = publications[0];

    await assert.rejects(
      common.writeReleaseReceipt(
        {
          ...first.job,
          releaseDirectory: first.job.releaseDirectory + "/../build-a",
        },
        first.receiptPath,
        first.receipt,
      ),
      /identity/u,
    );
    await assert.rejects(
      common.writeReleaseReceipt(
        {
          ...first.job,
          config: { coordinator: { dataDirectory: root + "/../other" } },
        },
        first.receiptPath,
        first.receipt,
      ),
      /exact and absolute/u,
    );
    await assert.rejects(
      common.writeReleaseReceipt(
        { ...first.job, id: "another-job" },
        first.receiptPath,
        first.receipt,
      ),
      /identity/u,
    );
    await common.writeReleaseReceipt(
      first.job,
      first.receiptPath,
      first.completed,
    );
    const stalePlan = await planDesktopPublicationRetention(channel);
    await withPublicationReceiptLock(channel, () =>
      planDesktopPublicationRetention(channel),
    );

    await rm(first.receiptPath);
    await mkdir(first.receiptPath);
    await assert.rejects(
      common.writeReleaseReceipt(first.job, first.receiptPath, first.receipt),
    );
    assert.equal(
      JSON.parse(await readFile(first.marker.receiptPath, "utf8")).status,
      "running",
    );
    assert.ok(
      (await planDesktopPublicationRetention(channel)).held.some(
        (item) => item.sourceCommit === first.job.sourceCommit,
      ),
    );
    await assert.rejects(applyDesktopPublicationRetention(stalePlan));
    await rm(first.receiptPath, { recursive: true });
    await common.writeReleaseReceipt(
      first.job,
      first.receiptPath,
      first.completed,
    );
    await rm(first.job.releaseDirectory, { recursive: true });
    assert.deepEqual(
      (await planDesktopPublicationRetention(channel)).remove.map(
        (item) => item.sourceCommit,
      ),
      [first.job.sourceCommit],
    );
    const savedReceipt = await readFile(first.marker.receiptPath, "utf8");

    for (const changes of [
      { id: "another-job" },
      { sourceCommit: "d".repeat(40) },
      { version: "9.0.0" },
      { kind: "foreign" },
      { completedAt: null },
    ]) {
      await writeFile(
        first.marker.receiptPath,
        JSON.stringify({ ...JSON.parse(savedReceipt), ...changes }),
      );
      await assert.rejects(
        planDesktopPublicationRetention(channel),
        /receipt identity/u,
      );
    }

    await writeFile(first.marker.receiptPath, "partial {");
    await assert.rejects(planDesktopPublicationRetention(channel));
    await writeFile(first.marker.receiptPath, savedReceipt);

    const markerPath = join(
      channel,
      first.job.sourceCommit,
      ".publication.json",
    );

    const savedMarker = await readFile(markerPath, "utf8");
    await writeFile(
      markerPath,
      JSON.stringify({
        ...first.marker,
        receiptPath: publications[1].marker.receiptPath,
      }),
    );
    await assert.rejects(
      planDesktopPublicationRetention(channel),
      /receipt binding/u,
    );
    await writeFile(markerPath, savedMarker);

    await rm(first.marker.receiptPath);
    assert.ok(
      (await planDesktopPublicationRetention(channel)).held.some(
        (item) => item.sourceCommit === first.job.sourceCommit,
      ),
    );
    await writeFile(first.marker.receiptPath, savedReceipt);
    const keeper = join(root, "keeper-receipt");
    await rename(first.marker.receiptPath, keeper);

    for (const makeAlias of [symlink, link]) {
      await makeAlias(keeper, first.marker.receiptPath);
      await assert.rejects(planDesktopPublicationRetention(channel));
      await rm(first.marker.receiptPath);
      assert.equal(await readFile(keeper, "utf8"), savedReceipt);
    }

    await rename(keeper, first.marker.receiptPath);
    const receipts = join(channel, ".publisher-receipts");
    await rename(receipts, receipts + "-moved");
    await symlink(receipts + "-moved", receipts);
    await assert.rejects(
      planDesktopPublicationRetention(channel),
      /physical directories/u,
    );
    await rm(receipts);
    await rename(receipts + "-moved", receipts);
    assert.deepEqual(
      (await planDesktopPublicationRetention(channel)).remove.map(
        (item) => item.sourceCommit,
      ),
      [first.job.sourceCommit],
    );

    const last = publications[2];
    await assert.rejects(
      publishDesktopFeeds({
        job: { ...last.job, id: "foreign" },
        live: { data: root, runtime: { version: "1.0.1" } },
        coordinator: { origin: "http://127.0.0.1:" + server.address().port },
      }),
    );
    assert.equal(
      JSON.parse(await readFile(last.marker.receiptPath, "utf8")).id,
      last.job.id,
    );
  },
);

test(
  "the real runtime marker and retirement reader retain durable evidence and serialize deletion",
  { skip: !publisher },
  async (t) => {
    const { writeStagedRuntimePublication } = await import(
      pathToFileURL(join(publisher, "scripts/private-ship-coordinator.mjs"))
    );

    const { writeReleaseReceipt, writeResult } = await import(
      pathToFileURL(join(publisher, "scripts/private-ship-common.mjs"))
    );

    const { tsImport } = await import("tsx/esm/api");

    const {
      NPM_REVISION_REQUIRED_FILES,
      formatNpmRevisionPackageRoot,
      pruneNpmRevisions,
      markNpmRevisionActivated,
    } = await tsImport(
      "../packages/omnyo-app/src/app-update/npm-revision.ts",
      import.meta.url,
    );

    const root = await realpath(
      await mkdtemp(join(tmpdir(), "publisher-runtime-receipts-")),
    );

    t.after(() => rm(root, { recursive: true, force: true }));
    const versions = join(root, "app-versions");

    const job = {
      id: "runtime-only-job",
      sourceCommit: "d".repeat(40),
      version: "1.0.1",
      channel: "latest",
      desktopPlatforms: [],
      releaseDirectory: join(root, "build"),
      config: { coordinator: { dataDirectory: root } },
    };

    const receiptPath = join(job.releaseDirectory, "receipt.json");

    const receipt = {
      schema: 1,
      id: job.id,
      sourceCommit: job.sourceCommit,
      version: job.version,
      status: "running",
      owner: { pid: process.pid },
    };

    await writeReleaseReceipt(job, receiptPath, receipt);
    const packageRoot = formatNpmRevisionPackageRoot(root, job.version);
    const installDir = join(versions, job.version);

    for (const file of [
      ...NPM_REVISION_REQUIRED_FILES,
      "package.json",
      "dist/runtime-identity.json",
    ]) {
      const path = join(packageRoot, file);
      await mkdir(path.substring(0, path.lastIndexOf("/")), {
        recursive: true,
      });
      await writeFile(
        path,
        file === "package.json"
          ? JSON.stringify({ version: job.version })
          : file.endsWith("runtime-identity.json")
            ? JSON.stringify({ runtimeSha256: "a".repeat(64) })
            : "fixture",
      );
    }

    await withPublicationLock(versions, () =>
      writeStagedRuntimePublication(
        { job, live: { data: root } },
        installDir,
        "a".repeat(64),
      ),
    );
    const markerPath = join(installDir, ".publication.json");
    const marker = JSON.parse(await readFile(markerPath, "utf8"));
    assert.ok(
      marker.receiptPath.startsWith(
        join(versions, ".publisher-receipts") + "/",
      ),
    );
    assert.equal(
      marker.receiptKind,
      undefined,
      "existing strict runtime readers retain schema compatibility",
    );
    await writeFile(markerPath, JSON.stringify({ ...marker, receiptPath }));
    await withPublicationLock(versions, () =>
      writeStagedRuntimePublication(
        { job, live: { data: root } },
        installDir,
        "a".repeat(64),
      ),
    );
    assert.equal(
      JSON.parse(await readFile(markerPath, "utf8")).receiptPath,
      marker.receiptPath,
    );
    await writeFile(
      markerPath,
      JSON.stringify({ ...marker, jobId: "foreign-job" }),
    );
    await assert.rejects(
      withPublicationLock(versions, () =>
        writeStagedRuntimePublication(
          { job, live: { data: root } },
          installDir,
          "a".repeat(64),
        ),
      ),
      /ownership_changed/u,
    );
    await writeFile(markerPath, JSON.stringify(marker));
    await writeResult(join(root, "private-server-update", "approved.json"), {
      schema: 2,
      activation: "idle-only",
      version: "1.0.2",
      protocolVersion: 1,
      sourceCommit: "e".repeat(40),
      runtimeSha256: "b".repeat(64),
      stagedAt: new Date().toISOString(),
    });

    const args = {
      bootstrapEntryPath: join(root, "bundled/dist/omnyo-app.js"),
      dataDir: root,
      keepPackageRoots: [],
    };

    assert.deepEqual((await pruneNpmRevisions(args)).removed, []);

    const complete = {
      ...receipt,
      status: "complete",
      owner: null,
      completedAt: new Date().toISOString(),
    };

    await rm(join(versions, ".publisher-receipts"), { recursive: true });
    await writeResult(receiptPath, complete);
    await writeFile(markerPath, JSON.stringify({ ...marker, receiptPath }));
    let mirrorWritten;
    let releasePrimary;

    const mirrored = new Promise((done) => {
      mirrorWritten = done;
    });

    const primaryGate = new Promise((done) => {
      releasePrimary = done;
    });

    const firstWriter = writePublicationReceipt(versions, receipt, {
      writePrimary: async () => {
        mirrorWritten();
        await primaryGate;
        await writeResult(receiptPath, receipt);
      },
    });

    await mirrored;
    assert.equal(
      JSON.parse(await readFile(receiptPath, "utf8")).status,
      "complete",
    );
    const firstRetirement = pruneNpmRevisions(args);

    try {
      await new Promise((done) => setTimeout(done, 40));
      assert.equal(
        JSON.parse(await readFile(markerPath, "utf8")).jobId,
        job.id,
      );
    } finally {
      releasePrimary();
      await firstWriter;
    }

    const [retirement] = await Promise.allSettled([firstRetirement]);

    if (retirement.status === "fulfilled")
      assert.deepEqual(retirement.value.removed, []);
    else assert.match(retirement.reason.message, /ownership changed/u);
    await writeFile(markerPath, JSON.stringify(marker));

    await writeReleaseReceipt(job, receiptPath, complete);
    await rm(job.releaseDirectory, { recursive: true });
    const savedReceipt = await readFile(marker.receiptPath, "utf8");
    await rm(marker.receiptPath);
    assert.deepEqual((await pruneNpmRevisions(args)).removed, []);
    const keeper = join(root, "saved-runtime-receipt");
    await writeFile(keeper, savedReceipt);
    await symlink(keeper, marker.receiptPath);
    await assert.rejects(pruneNpmRevisions(args), /physical/u);
    await rm(marker.receiptPath);
    await writeFile(marker.receiptPath, savedReceipt);

    for (const changed of [
      { version: "9.0.0" },
      { sourceCommit: "f".repeat(40) },
      { id: "wrong" },
      { completedAt: null },
    ]) {
      await writeFile(
        marker.receiptPath,
        JSON.stringify({ ...JSON.parse(savedReceipt), ...changed }),
      );
      await assert.rejects(pruneNpmRevisions(args), /receipt identity/u);
    }

    await writeFile(marker.receiptPath, savedReceipt);
    await writeFile(
      markerPath,
      JSON.stringify({
        ...marker,
        receiptPath: marker.receiptPath.replace(/[^/]+$/u, "elsewhere.json"),
      }),
    );
    await assert.rejects(pruneNpmRevisions(args), /receipt binding/u);
    await writeFile(markerPath, JSON.stringify(marker));
    await markNpmRevisionActivated(root, {
      kind: "npm",
      version: job.version,
      packageRoot,
    });
    assert.deepEqual((await pruneNpmRevisions(args)).removed, []);
    await writeFile(markerPath, JSON.stringify(marker));
    await writeFile(
      marker.receiptPath,
      JSON.stringify({
        ...JSON.parse(savedReceipt),
        owner: { pid: process.pid },
      }),
    );
    assert.deepEqual((await pruneNpmRevisions(args)).removed, []);
    await writeFile(marker.receiptPath, savedReceipt);

    const owner = {
      pid: process.pid,
      nonce: "resumed-attempt",
      id: job.id,
      sourceCommit: job.sourceCommit,
    };

    await writeResult(join(job.releaseDirectory, "runner.lock"), owner);
    const resumed = { ...receipt, owner };
    await writeReleaseReceipt(job, receiptPath, resumed);
    await assert.rejects(
      writeReleaseReceipt(job, receiptPath, complete),
      /release attempt/u,
    );
    await writeReleaseReceipt(job, receiptPath, {
      ...resumed,
      owner: null,
      status: "complete",
      completedAt: new Date().toISOString(),
    });
    await rm(join(job.releaseDirectory, "runner.lock"));
    await assert.rejects(
      writeReleaseReceipt(job, receiptPath, complete),
      /newer release attempt/u,
    );
    await withPublicationLock(versions, () =>
      writeReleaseReceipt(job, receiptPath, {
        ...resumed,
        owner: null,
        status: "complete",
        completedAt: new Date().toISOString(),
      }),
    );
    let pruning;
    await withPublicationLock(versions, async () => {
      pruning = pruneNpmRevisions(args);
      await new Promise((done) => setTimeout(done, 30));
      assert.equal(
        JSON.parse(await readFile(markerPath, "utf8")).jobId,
        job.id,
      );
    });
    assert.deepEqual((await pruning).removed, [job.version]);
    assert.equal(
      JSON.parse(await readFile(marker.receiptPath, "utf8")).status,
      "complete",
    );
  },
);
