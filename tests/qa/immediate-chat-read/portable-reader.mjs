import { createServer } from "node:http";
import { once } from "node:events";
import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { buildNativeReadDocument } from "../../../packages/client-core/src/native-read-document.ts";

const [modulePath, receiptPath] = process.argv.slice(2);

if (!modulePath || !receiptPath)
  throw new Error("Specify Playwright and a receipt path");

const { chromium } = await import(modulePath);

const server = createServer((_req, res) => {
  res.setHeader("Content-Type", "text/html");
  res.end("<!doctype html><title>Fixture</title>");
});

server.listen(0, "127.0.0.1");

await once(server, "listening");

const origin = "http://127.0.0.1:" + server.address().port;

const browser = await chromium.launch({
  executablePath:
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
  chromiumSandbox: true,
});

try {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(origin + "/threads/thr_demo");
  const now = Date.now();

  const grant = {
    serverOrigin: origin,
    serverIdentity: "test-server",
    memberId: "test-member",
    runtimeId: "test-runtime",
    projectIds: ["demo"],
    threadIds: ["thr_demo", "thr_second"],
    issuedAt: now,
    expiresAt: now + 60000,
  };

  await page.evaluate(async (grant) => {
    const scope = JSON.stringify([
      JSON.stringify([grant.serverOrigin, grant.serverIdentity]),
      grant.memberId,
      grant.runtimeId,
    ]);

    const chat = {
      id: "thr_demo",
      projectId: "demo",
      title: "Verified screenshot chat",
      deletedAt: null,
      archivedAt: null,
      visibility: "visible",
    };

    const other = { ...chat, id: "thr_second", title: "Second saved chat" };

    const refused = {
      ...chat,
      id: "thr_no_access",
      title: "Unauthorized title",
    };

    localStorage.setItem(
      "omnyo.sidebar-bootstrap.2",
      JSON.stringify({
        scope,
        savedAt: grant.issuedAt,
        data: {
          projects: [],
          personalProject: {
            id: "demo",
            name: "Demo",
            threads: [chat, other, refused],
          },
        },
      }),
    );
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 90;
    const c = canvas.getContext("2d");
    c.fillStyle = "#17b687";
    c.fillRect(0, 0, 160, 90);

    const blob = await new Promise((resolve) =>
      canvas.toBlob(resolve, "image/png"),
    );

    const db = await new Promise((ok, no) => {
      const open = indexedDB.open("omnyo-thread-open-snapshots", 1);
      open.onupgradeneeded = () =>
        open.result.createObjectStore("snapshots", { keyPath: "key" });
      open.onsuccess = () => ok(open.result);
      open.onerror = () => no(open.error);
    });

    const tx = db.transaction("snapshots", "readwrite");

    for (const thread of [chat, other, refused]) {
      const row = {
        id: "message",
        threadId: thread.id,
        kind: "conversation",
        role: "assistant",
        text:
          thread.id === "thr_demo"
            ? "Exact saved message <img src=x onerror=alert(1)>"
            : "Content: " + thread.title,
      };

      tx.objectStore("snapshots").put({
        schema: 3,
        ...(thread === other ? { coverage: "first-screen" } : {}),
        key: grant.serverOrigin + "\0" + scope + "\0" + thread.id,
        origin: grant.serverOrigin,
        scope,
        threadId: thread.id,
        runtimeId: grant.runtimeId,
        savedAt: grant.issuedAt,
        bootstrap: thread,
        timeline: { runtimeId: grant.runtimeId, rows: [row] },
        thumbnails: [
          {
            src: "/api/v1/synthetic",
            blob,
            expiresAt: grant.expiresAt,
            rowIds: ["message"],
          },
        ],
      });
    }

    await new Promise((ok, no) => {
      tx.oncomplete = ok;
      tx.onerror = () => no(tx.error);
    });
    db.close();
  }, grant);
  const documents = [];

  for (const thread of ["thr_demo", "thr_second", "thr_no_access"])
    documents.push(
      buildNativeReadDocument(grant, "/projects/demo/threads/" + thread),
    );

  const html = documents[0],
    hash = html.match(/script-src '(sha256-[^']+)'/u)[1],
    code = html.match(/<script>([\s\S]*?)<\/script>/u)[1];

  assert.equal(
    hash,
    "sha256-" + createHash("sha256").update(code).digest("base64"),
  );
  await context.setOffline(true);
  let privateRequests = 0;
  page.on("request", (req) => {
    if (new URL(req.url()).pathname.startsWith("/api/")) privateRequests++;
  });
  const times = [];

  for (let trial = 0; trial < 3; trial++) {
    const started = performance.now();
    await page.setContent(html);

    const pixels = await page
      .locator("article[data-timeline-row-id=message] img")
      .evaluate(async (img) => {
        await img.decode();
        await new Promise(requestAnimationFrame);
        const canvas = document.createElement("canvas");
        canvas.width = 1;
        canvas.height = 1;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, 1, 1);
        const rect = img.getBoundingClientRect();

        return {
          color: [...ctx.getImageData(0, 0, 1, 1).data],
          width: img.naturalWidth,
          height: img.naturalHeight,
          visible:
            rect.width > 0 &&
            rect.height > 0 &&
            rect.top < innerHeight &&
            rect.bottom > 0,
        };
      });

    times.push(Math.round(performance.now() - started));
    assert.deepEqual(pixels, {
      color: [23, 182, 135, 255],
      width: 160,
      height: 90,
      visible: true,
    });
    assert.equal(
      await page.locator("article p").textContent(),
      "Exact saved message <img src=x onerror=alert(1)>",
    );
    assert.equal(await page.locator("a[data-sidebar-thread-id]").count(), 2);
    assert.equal(await page.getByText("Unauthorized title").count(), 0);
    assert.equal(
      await page.locator("input,textarea,[contenteditable=true]").count(),
      0,
    );
    await page.locator("[data-sidebar-thread-id=thr_second]").click();
    await page.getByText("Content: Second saved chat").waitFor();
    assert.equal(
      await page.locator("[data-saved-coverage]").textContent(),
      "Saved recent messages",
    );
  }

  await page.setContent(documents[2]);
  assert.equal(await page.locator("article").count(), 0);
  await page.setContent(html);
  await page.locator("article p").waitFor();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("omnyo-saved-read-revoked")),
  );
  assert.equal(await page.locator("article,nav a,img").count(), 0);

  const forged = buildNativeReadDocument(
    { ...grant, memberId: "other" },
    "/projects/demo/threads/thr_demo",
  );

  await page.setContent(forged);
  await page
    .getByText("This chat is waiting to sync to this device.")
    .waitFor();
  assert.equal(await page.locator("article,nav a,img").count(), 0);

  const expired = buildNativeReadDocument(
    { ...grant, expiresAt: now },
    "/projects/demo/threads/thr_demo",
  );

  await page.setContent(expired);
  assert.equal(await page.locator("article,nav a,img").count(), 0);
  assert.equal(privateRequests, 0);
  await writeFile(
    receiptPath,
    JSON.stringify({
      surface:
        "Mac Chrome portable document, synthetic preseeded store; renderer contract only",
      scriptDigest: hash,
      offline: true,
      correctTextAndImagePixels: true,
      savedSidebarNavigation: true,
      privateRequests,
      expiredDenied: true,
      revocationRemoved: true,
      memberMismatchDenied: true,
      unlistedThreadDenied: true,
      documentInstallThroughVerifiedImageMs: times,
    }) + "\n",
  );
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
