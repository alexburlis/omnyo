import { describe, expect, it } from "vitest";
import { repairMessageDirectiveLines } from "./markdown-message-directive-repair.js";

const NAMES = new Set(["status-table", "file-card", "callout"]);

describe("repairMessageDirectiveLines", () => {
  it.each([
    [
      "backslash-escaped quotes",
      '::status-table{labels="A|B" values="\\"Can\'t do that\\"|Done" tones="positive|positive"}',
      '::status-table{labels="A|B" values="&quot;Can\'t do that&quot;|Done" tones="positive|positive"}',
    ],
    [
      "bare quotes inside a value",
      '::status-table{labels="A|B" values="Ok|"Opened" after 1.5 s" tones="positive|warning"}',
      '::status-table{labels="A|B" values="Ok|&quot;Opened&quot; after 1.5 s" tones="positive|warning"}',
    ],
    [
      "a stray closing brace between attributes",
      '::status-table{labels="A|B"}" values="Ok|Ok"}',
      '::status-table{labels="A|B" values="Ok|Ok"}',
    ],
    [
      "a missing closing quote on the last value",
      '::status-table{labels="A" values="Ok" tones="positive}',
      '::status-table{labels="A" values="Ok" tones="positive"}',
    ],
    [
      "an escaped apostrophe in a single-quoted value",
      "::callout{text='It\\'s ready'}",
      "::callout{text='It&#39;s ready'}",
    ],
    [
      "a status-table written with square brackets",
      '::status-table[columns="Check | State | Target | Purpose" rows="ETA + Stage C | live | 02:34:00 UTC | Verify final yields, thread health, restoration, then advance to 1,800/hr; Expiry fallback | live | 04:09:43 UTC | Terminal cleanup check if ETA does not settle"]',
      '::status-table{columns="Check | State | Target | Purpose" rows="ETA + Stage C | live | 02:34:00 UTC | Verify final yields, thread health, restoration, then advance to 1,800/hr; Expiry fallback | live | 04:09:43 UTC | Terminal cleanup check if ETA does not settle"}',
    ],
    [
      "a file-card written with square brackets",
      '::file-card[path="/Users/developer/projects/acme/acme-worker/docs/plans/price-backfill.md" title="Backfill Plan Record" summary="Updated with Ramp 1 root cause, abe99d9 deploy, and Ramp 2 metrics"]',
      '::file-card{path="/Users/developer/projects/acme/acme-worker/docs/plans/price-backfill.md" title="Backfill Plan Record" summary="Updated with Ramp 1 root cause, abe99d9 deploy, and Ramp 2 metrics"}',
    ],
    [
      "a bracket directive containing a closing bracket and inner quotes",
      '::file-card[path="/tmp/a.md" title="[P1] Fix \\"crash\\""]',
      '::file-card{path="/tmp/a.md" title="[P1] Fix &quot;crash&quot;"}',
    ],
    [
      "a bracket directive in a blockquote",
      '> ::file-card[path="/tmp/a.md" title="Plan"]',
      '> ::file-card{path="/tmp/a.md" title="Plan"}',
    ],
    [
      "a glued bracket directive between prose",
      'Intro ::file-card[path="/tmp/a.md" title="Plan"] tail',
      'Intro ::file-card{path="/tmp/a.md" title="Plan"} tail',
    ],
  ])("repairs %s", (_name, input, expected) => {
    expect(repairMessageDirectiveLines(`Intro\n${input}\n\nOutro`, NAMES)).toBe(
      `Intro\n${expected}\n\nOutro`,
    );
  });

  it.each([
    ["a valid directive", '::status-table{labels="A|B" values="x|y" hidden}'],
    ["curly quotes", '::callout{text="Say “hi” and it\'s done"}'],
    ["an unregistered directive", '::inline-vis{file="a \\"b\\".html"}'],
    ["an unregistered bracket directive", '::inline-vis[file="a.html"]'],
    [
      "a directive with label and curly attributes",
      '::status-table[label]{labels="A" values="1"}',
    ],
    ["a bracket label without assignments", "::callout[Plain label]"],
    ["a bracket label containing prose and equals", "::callout[Use x=1 here]"],
    ["a streaming directive", '::callout{text="Say \\"hi'],
    ["a streaming bracket directive", '::file-card[path="/a'],
    ["indented code", '    ::callout{text="Say \\"hi\\""}'],
    ["indented bracket code", '    ::file-card[path="/a" title="A"]'],
    [
      "inline code bracket directive",
      'Run `::file-card[path="/a" title="A"]` first.',
    ],
    ["escaped colon bracket directive", '\\::file-card[path="/a" title="A"]'],
    ["container fence bracket directive", ':::file-card[path="/a" title="A"]'],
    ["emphasized bracket directive", '*::file-card[path="/a" title="A"]*'],
    [
      "linked bracket directive",
      '[::file-card[path="/a" title="A"]](https://example.com)',
    ],
  ])("leaves %s unchanged", (_name, input) => {
    expect(repairMessageDirectiveLines(input, NAMES)).toBe(input);
  });

  it("leaves directives inside fenced code unchanged", () => {
    const input = [
      "```md",
      '::callout{text="Say \\"hi\\""}',
      '::file-card[path="/a" title="A"]',
      "```",
    ].join("\n");

    expect(repairMessageDirectiveLines(input, NAMES)).toBe(input);
  });
});
