import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { checkHierarchy } from "./hierarchy.mjs";
import { checkNewChat } from "./new-chat.mjs";
import { checkReply } from "./reply.mjs";
import { requestCases } from "./request-cases.mjs";
import { checkWorkspaceInbox } from "./workspace-inbox.mjs";
import { checkWorkspaceNavigation } from "./workspace-navigation.mjs";

const windows = {
  N01: [1354, 910],
  N02: [1024, 768],
  N03: [900, 700],
  N04: [1280, 800],
  N05: [320, 568],
  N06: [1110, 750],
  N07: [1100, 720],
  N08: [390, 844],
  N09: [1230, 800],
  N10: [1100, 680],
  N11: [740, 340],
  N12: [390, 844],
  N13: [860, 610],
  N14: [1200, 720],
  N15: [604, 605],
  D01: [1180, 740],
  D02: [1280, 840],
  D03: [390, 844],
  D04: [1060, 700],
  D05: [970, 690],
  D06: [1220, 780],
  D07: [1050, 690],
  D08: [390, 740],
  D09: [1300, 780],
  D10: [375, 620],
  D11: [390, 680],
  D12: [1380, 900],
  D13: [1240, 750],
  D14: [940, 675],
  D15: [568, 320],
  D16: [1290, 744],
  P01: [1354, 910],
  P02: [1200, 730],
  P03: [1080, 735],
  P04: [1360, 860],
  P05: [1280, 800],
  P06: [1024, 768],
  P07: [1070, 710],
  P08: [390, 844],
  P09: [1440, 880],
  P10: [980, 690],
  P11: [320, 568],
  P12: [1150, 800],
  P13: [1100, 730],
  P14: [390, 740],
  P15: [1200, 800],
  P16: [1920, 1080],
  R01: [1000, 660],
  R02: [1250, 830],
  R03: [1140, 760],
  R04: [1280, 810],
  R05: [320, 568],
  R06: [1260, 790],
  R07: [920, 660],
  R08: [390, 770],
  R09: [1440, 880],
  R10: [1210, 760],
  R11: [1320, 780],
  R12: [360, 720],
  R13: [1150, 740],
  Q01: [1280, 800],
  Q02: [1200, 720],
  Q03: [1120, 700],
  Q04: [1210, 730],
  Q05: [1150, 730],
  Q06: [1220, 740],
  Q07: [568, 320],
  Q08: [1200, 790],
  Q09: [1350, 840],
  Q10: [360, 640],
  S01: [1300, 820],
  S02: [1354, 910],
  S03: [1070, 735],
  S04: [1200, 800],
  S05: [1240, 800],
  S06: [1100, 740],
  S07: [1080, 705],
  S08: [1260, 750],
  S09: [1290, 790],
  S10: [1180, 730],
  S11: [1300, 820],
  S12: [1220, 790],
  S13: [1190, 750],
  S14: [1290, 800],
  S15: [1180, 740],
  S16: [1060, 680],
  S17: [1110, 750],
  S18: [390, 844],
  S19: [390, 770],
  S20: [1210, 670],
  S21: [1290, 744],
  S22: [1120, 720],
  S23: [1020, 680],
  S24: [1120, 710],
  E01: [1080, 740],
  E02: [1080, 740],
  E03: [390, 760],
  E04: [390, 760],
  E05: [1080, 750],
  E06: [1100, 720],
  E07: [1120, 735],
  E08: [1170, 765],
  E09: [980, 705],
  E10: [390, 760],
  E11: [1080, 740],
  E12: [1180, 730],
  E13: [1180, 730],
  E14: [1180, 730],
  E15: [1080, 710],
  E16: [390, 380],
  E17: [1100, 740],
  E18: [1160, 740],
  E19: [1100, 740],
  E20: [1180, 740],
  E21: [1180, 750],
  E22: [390, 700],
  E23: [390, 760],
  E24: [568, 320],
  I01: [1354, 910],
  I02: [1354, 910],
  I03: [1354, 910],
  I04: [1354, 910],
  I05: [1354, 910],
  I06: [1354, 910],
  I07: [1354, 910],
  I08: [1354, 910],
  I09: [1354, 910],
  I10: [1354, 910],
  I11: [320, 568],
  I12: [390, 380],
  I13: [1150, 720],
  I14: [1240, 780],
  I15: [1270, 810],
  I16: [1270, 810],
  I17: [1270, 810],
  I18: [1270, 810],
  I19: [1270, 810],
  I20: [1270, 810],
  I21: [1270, 810],
  I22: [390, 844],
  I23: [320, 568],
  I24: [390, 380],
  I25: [568, 320],
  I26: [1170, 740],
  ...Object.fromEntries(requestCases.map(({ id, size }) => [id, size])),
};

export async function checkWorkspace(browser, url, expect) {
  const failures = [];
  const seen = new Set();
  const filter = process.env.OMNYO_PLAYGROUND_CASES?.split(",");
  const output = process.env.OMNYO_PLAYGROUND_CAPTURES;

  if (output) await mkdir(output, { recursive: true });

  async function run(id, exercise, scenario = "pilot") {
    assert(
      Object.hasOwn(windows, id) && !seen.has(id),
      "Unknown or duplicate case " + id,
    );
    seen.add(id);

    if (filter && !filter.includes(id)) return;
    const [width, height] = windows[id];

    const page = await browser.newPage({
      viewport: { width, height },
      hasTouch: width < 500 || id === "I25",
      colorScheme: "dark",
      reducedMotion: "reduce",
    });

    page.setDefaultTimeout(4000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    const target = new URL(url);
    target.search = "?scene=1&composer=inbox";

    if (scenario !== "inbox") target.searchParams.set("case", scenario);

    let captured = false;

    async function capture() {
      if (!output || captured) return;
      await page.screenshot({
        path: join(output, id + ".png"),
        animations: "disabled",
      });
      captured = true;
    }

    try {
      if (id === "P16")
        await page.addInitScript(() =>
          localStorage.setItem("omnyo.chat.width", "full"),
        );
      await page.goto(target.href);
      await page
        .locator("[data-app-content-shell]")
        .waitFor({ state: "visible" });

      if (scenario !== "first")
        await page
          .locator("[data-workspace-footer]")
          .first()
          .waitFor({ state: "visible", timeout: 10000 });
      await page.evaluate(() => document.fonts.ready);
      await exercise(page, capture);
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      assert.deepEqual(errors, []);

      const extra = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );

      assert(extra <= 1, "Document overflows by " + extra + "px");

      await capture();
    } catch (error) {
      failures.push(id);
      console.error(
        "CASE " + id + " failed",
        String(error.stack).split("\n").slice(0, 14).join("\n").slice(0, 740),
        errors.slice(0, 2),
      );

      if (output)
        await page
          .screenshot({
            path: join(output, id + "-failed.png"),
            animations: "disabled",
          })
          .catch(() => {});
    } finally {
      await page.close();
    }
  }

  for (const check of [
    checkWorkspaceNavigation,
    checkHierarchy,
    checkNewChat,
    checkReply,
    checkWorkspaceInbox,
  ])
    await check(run, expect);
  assert.equal(
    seen.size,
    Object.keys(windows).length,
    "All workspace cases exercised",
  );

  if (filter) assert(filter.every((id) => seen.has(id)));
  assert.deepEqual(
    failures,
    [],
    "Failed workspace cases: " + failures.join(", "),
  );
  console.log("PASS: " + (filter?.length ?? seen.size) + " workspace states");
}
