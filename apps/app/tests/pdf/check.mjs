import { chromium } from "playwright-core";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { buildFixture } from "./build.mjs";

const data = JSON.parse(
  await readFile(new URL("column-alignment.json", import.meta.url), "utf8"),
);

const file = await readFile(new URL("column-alignment.pdf", import.meta.url));

assert.equal(createHash("sha256").update(file).digest("hex"), data.sha256);

// INVARIANT: Preserve every object offset and move only the xref to exercise non-contiguous reads.
const start = file.indexOf("\nxref\n") + 1;

assert.ok(start > 0);

const pad = 583 * 1024 - file.length - 2;

const sized = Buffer.concat([
  file.subarray(0, start),
  Buffer.alloc(pad, 32),
  Buffer.from(
    file
      .subarray(start)
      .toString("latin1")
      .replace("startxref\n" + start, "startxref\n" + (start + pad)),
    "latin1",
  ),
]);

assert.equal(sized.length, 583 * 1024);

let mode = "whole";

let requests = 0;

const types = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "application/javascript",
  ".wasm": "application/wasm",
};

const artifacts = process.env.PDF_QA_DIR;

const failures = [];

let browser, server;

const shot = async (page, name) => {
  if (artifacts)
    await page.screenshot({ path: join(artifacts, name + ".png") });
};

function compare(actual, expected) {
  return Math.max(...actual.map((n, i) => Math.abs(n - expected[i]))) <= 1;
}

function rotate([l, t, r, b], turn) {
  return [
    [l, t, r, b],
    [data.height - b, l, data.height - t, r],
    [data.width - r, data.height - b, data.width - l, data.height - t],
    [t, data.width - r, b, data.width - l],
  ][turn];
}

async function checkDisposal(page, action) {
  const canvas = await page.locator("canvas[data-page]").elementHandle();
  assert.ok(await canvas.evaluate((el) => el.width > 0 && el.height > 0));

  try {
    await action();
    assert.deepEqual(
      await canvas.evaluate((el) => [el.isConnected, el.width, el.height]),
      [false, 0, 0],
      "A discarded PDF canvas still holds pixels",
    );
  } finally {
    await canvas.dispose();
  }
}

async function check(page, url) {
  page.on("pageerror", (e) => failures.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") failures.push(m.text());
  });
  page.setDefaultTimeout(7500);
  await page.goto(url);
  assert.equal(page.url(), url);
  assert.equal(await page.title(), "Omnyo PDF fixture");

  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();

  await click("Open");
  await page.locator("canvas[data-page], [role=alert]").first().waitFor();
  assert.equal(
    await page.locator("[role=alert],vite-error-overlay").count(),
    0,
  );
  const sheet = page.locator("[data-pdf-sheet]");
  const find = page.getByLabel("Find in PDF");
  await find.fill("ORBIT");
  await page.getByText("1/8", { exact: true }).waitFor();
  const marks = page.locator("[data-pdf-mark=active],[data-pdf-mark=result]");
  let boxes = 0;

  for (const entry of data.pages) {
    const field = page.getByLabel("Page number");
    await field.fill(String(entry.page));

    if (entry.page === 1) await field.press("Enter");
    else await checkDisposal(page, () => field.press("Enter"));

    for (const turn of [0, 3, 2, 1]) {
      const canvas = page.locator(
        `canvas[data-page="${entry.page}"][data-turn="${turn}"]`,
      );

      await canvas.waitFor();
      const bounds = await sheet.boundingBox();
      assert.ok(
        bounds.width > 450 && bounds.height > 450,
        JSON.stringify(bounds),
      );
      const w = turn % 2 ? data.height : data.width;
      const h = turn % 2 ? data.width : data.height;
      assert.equal(await marks.count(), 2);

      for (const [index, target] of entry.targets.entries()) {
        const rect = await marks.nth(index).boundingBox();

        const actual = [
          rect.x - bounds.x,
          rect.y - bounds.y,
          rect.x + rect.width - bounds.x,
          rect.y + rect.height - bounds.y,
        ];

        const expected = rotate(target.inkBox, turn).map(
          (v, i) => v * (i % 2 ? bounds.height / h : bounds.width / w),
        );

        const ink = await canvas.evaluate((el, [x, y, right, bottom]) => {
          const rect = el.getBoundingClientRect();
          const k = el.width / rect.width;
          const m = el.height / rect.height;

          const { data } = el
            .getContext("2d")
            .getImageData(x * k, y * m, (right - x) * k, (bottom - y) * m);

          let dark = 0;

          for (let i = 0; i < data.length; i += 4)
            if (
              data[i] < 60 &&
              data[i + 1] < 100 &&
              data[i + 2] < 120 &&
              data[i + 3] === 255
            )
              dark++;

          return dark;
        }, expected);

        assert.ok(
          ink > 100,
          "The expected word must be painted under its highlight",
        );

        assert.ok(
          compare(actual, expected),
          JSON.stringify({ turn, entry: entry.page, actual, expected }),
        );
        assert.ok(
          !compare(
            actual.map((v, i) => v + (i % 2 ? 0 : 3)),
            expected,
          ),
        );
        boxes++;
      }

      if (turn === 0) {
        if (entry.page === 1) await shot(page, "alignment");

        for (const target of entry.targets) {
          const [[l, t], [, , r, b]] = target.lineBoxes;
          const x = (v) => bounds.x + (v * bounds.width) / w;
          const y = (v) => bounds.y + (v * bounds.height) / h;
          await page.mouse.move(x(l + 2), y(t + 4));
          await page.mouse.down();
          await page.mouse.move(x(r - 1), y(b - 1), { steps: 8 });
          await page.mouse.up();

          const text = await page
            .getByRole("region", { name: "PDF viewer" })
            .evaluate((el) => {
              const clipboardData = new DataTransfer();
              el.dispatchEvent(
                new ClipboardEvent("copy", {
                  bubbles: true,
                  cancelable: true,
                  clipboardData,
                }),
              );

              return clipboardData.getData("text/plain");
            });

          assert.equal(text, target.wrapLines.join("\n"));

          if (entry.page === 1 && target === entry.targets[0]) {
            const colors = await sheet.evaluate((el) => {
              const style = getComputedStyle(el);

              return [
                style.backgroundColor,
                style.color,
                ...["selection", "active", "result"].map(
                  (mode) =>
                    getComputedStyle(
                      el.querySelector(`[data-pdf-mark="${mode}"]`),
                    ).backgroundColor,
                ),
              ];
            });

            assert.deepEqual(colors.slice(0, 2), [
              "rgb(255, 255, 255)",
              "rgb(0, 0, 0)",
            ]);
            assert.equal(new Set(colors).size, 5);

            for (const mark of colors.slice(2))
              assert.match(mark, /^rgba\(.+, 0\.[0-9]+\)$/u);
          }
        }
      }

      if (entry.page === 2 && turn === 3) await shot(page, "rotated");
      await checkDisposal(page, () => click("Rotate left"));

      if (turn === 1)
        await page
          .locator(`canvas[data-page="${entry.page}"][data-turn="0"]`)
          .waitFor();
    }
  }

  await click("Next match");
  await page.getByText("2/8", { exact: true }).waitFor();
  await page.locator("canvas[data-page='1']").waitFor();

  const before = await sheet.boundingBox();
  await click("Zoom in");
  await click("Zoom in");
  const zoomed = await sheet.boundingBox();
  assert.ok(zoomed.width > before.width);

  const mark = await page
    .locator("[data-pdf-mark=active]")
    .first()
    .boundingBox();

  const coords = [
    mark.x - zoomed.x,
    mark.y - zoomed.y,
    mark.x + mark.width - zoomed.x,
    mark.y + mark.height - zoomed.y,
  ];

  assert.ok(
    compare(
      coords,
      data.pages[0].targets[1].inkBox.map(
        (v, i) =>
          v * (i % 2 ? zoomed.height / data.height : zoomed.width / data.width),
      ),
    ),
  );

  await find.fill("ORBIT L1");
  await page.getByText("1/1", { exact: true }).waitFor();
  await click("Next page");
  await page.locator("canvas[data-page='2']").waitFor();
  await click("Next match");
  await page.locator("canvas[data-page='1']").waitFor();

  await click("Fit page");
  await page.setViewportSize({ width: 370, height: 140 });
  await page.waitForFunction(
    (limit) => document.querySelector("[data-pdf-sheet]")?.clientWidth < limit,
    data.width * 0.25,
  );
  await click("Zoom out");
  assert.equal(await page.getByLabel("Fit page").textContent(), "Fit");
  await page.setViewportSize({ width: 370, height: 640 });
  await find.fill("AXIS");
  await page.getByText("1/4", { exact: true }).waitFor();
  await page.locator("[data-pdf-mark=active]").first().waitFor();

  const axis = await page
    .locator("[data-pdf-mark=active]")
    .first()
    .boundingBox();

  const small = await sheet.boundingBox();
  assert.ok(
    compare(
      [
        axis.x - small.x,
        axis.y - small.y,
        axis.x + axis.width - small.x,
        axis.y + axis.height - small.y,
      ],
      data.pages[0].verticalInkBox.map(
        (v, i) =>
          v * (i % 2 ? small.height / data.height : small.width / data.width),
      ),
    ),
  );
  await shot(page, "narrow");
  await checkDisposal(page, () =>
    Promise.all([
      page.workers()[0].waitForEvent("close", { timeout: 5000 }),
      click("Close"),
    ]),
  );
  assert.equal(page.workers().length, 0);
  assert.equal(await page.locator("canvas").count(), 0);
  assert.deepEqual(failures, []);
  console.log({ boxes, columns: 8, failures });
}

async function run() {
  const assets = await buildFixture();
  server = createServer((req, res) => {
    if (req.url === "/pdf") {
      if (mode !== "whole") {
        requests++;
        const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? "");
        assert.ok(range);
        const first = Number(range[1]);
        const end = Math.min(Number(range[2]), sized.length - 1);
        assert.ok(first <= end && end - first < 65536);
        res.writeHead(206, {
          "content-type": "application/pdf",
          "cache-control": "no-store",
          etag: mode === "stale" && first !== 0 ? '"changed"' : '"original"',
          "content-range": "bytes " + first + "-" + end + "/" + sized.length,
          "content-length": end - first + 1,
        });
        res.end(sized.subarray(first, end + 1));

        return;
      }

      res.writeHead(200, {
        "content-type": "application/pdf",
        "content-length": file.length,
      });
      res.end(file);

      return;
    }

    const asset = assets.get(req.url);

    if (!asset) {
      res.writeHead(204);
      res.end();

      return;
    }

    res.writeHead(200, {
      "content-type": types[extname(req.url)] ?? "application/octet-stream",
    });
    res.end(asset);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  const url =
    "http://127.0.0.1:" + server.address().port + "/tests/pdf/index.html";

  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH,
    headless: true,
    args: ["--disable-gpu"],
  });
  console.log(browser.version(), url);

  for (const deviceScaleFactor of [1, 2]) {
    const page = await browser.newPage({
      viewport: { width: 880, height: 760 },
      deviceScaleFactor,
    });

    try {
      mode = "whole";
      await check(page, url);
      mode = "stale";
      requests = 0;
      await page.getByText("Open", { exact: true }).click();
      await page
        .getByRole("alert")
        .getByText(/Refresh the preview/)
        .waitFor();
      assert.ok(requests >= 2);
      assert.equal(await page.locator("canvas").count(), 0);
      mode = "ranges";
      requests = 0;
      await page.getByText("Try again").click();
      await page.locator("canvas[data-page='1']").waitFor();
      assert.ok(requests >= 2);
      await page.getByText("Close", { exact: true }).click();
      assert.deepEqual(failures, []);
      console.log(
        "583 KiB stale rejection, refresh and ranged paint passed",
        requests,
      );
    } catch (e) {
      console.error(
        failures,
        (await page.locator("body").innerText()).slice(0, 500),
      );
      await shot(page, "failure");
      throw e;
    } finally {
      await page.close();
    }
  }
}

try {
  await run();
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser?.close();
  server?.closeAllConnections();

  if (server) await new Promise((resolve) => server.close(resolve));
}

process.exit(process.exitCode ?? 0);
