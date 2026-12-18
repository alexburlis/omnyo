import { type CSSProperties, type ReactNode } from "react";
import { MarkdownPreview } from "./markdown-preview";
import { StoryCard, StoryRow } from "../../../.ladle/story-card";

const STAGE_VARS = {
  "--md-content-w": "680px",
} as CSSProperties;

export default {
  title: "components/Markdown Preview",
};

export function LocalFileLinks() {
  return (
    <div className="w-full max-w-sm resize-x overflow-auto border border-border p-4">
      <MarkdownPreview
        content={[
          "Updated plan in [docs/adr/0004-week-state-sync.md](/workspace/docs/adr/0004-week-state-sync.md) before the sync review.",
          "Saw [`packages/config/src/runtime.ts`](/workspace/packages/config/src/runtime.ts) linked from the ADR index.",
          "Read [the **updated _sync plan_**](/workspace/docs/adr/0004-week-state-sync.md) before review.",
          "Updated `docs/adr/0004-week-state-sync.md` before review.",
          "Read [the plan 👩🏽‍💻](/workspace/docs/adr/0004-week-state-sync.md) before review.",
        ].join("\n\n")}
        linkRouting={{
          localFile: {
            absoluteLinks: { kind: "trusted-host" },
            relativeLinks: { baseDir: "/workspace", rootPath: "/workspace" },
            onOpenLink: () => true,
          },
        }}
      />
    </div>
  );
}

function PreviewStage({ children }: { children: ReactNode }) {
  return (
    <div
      className="@container/page mx-auto w-full max-w-[1280px] overflow-hidden rounded-md border border-border bg-background p-4"
      style={STAGE_VARS}
    >
      <div className="mx-auto max-w-[680px]">{children}</div>
    </div>
  );
}

function storyScreenDataUrl({
  accent,
  height,
  label,
  width,
}: {
  accent: string;
  height: number;
  label: string;
  width: number;
}) {
  const headerHeight = Math.max(8, Math.round(height * 0.09));
  const inset = Math.max(4, Math.round(Math.min(width, height) * 0.05));
  const fontSize = Math.max(10, Math.round(Math.min(width, height) * 0.07));

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" rx="12" fill="#18181b" stroke="#52525b" stroke-width="2"/><rect x="${inset}" y="${inset}" width="${Math.max(8, width - inset * 2)}" height="${headerHeight}" rx="6" fill="${accent}"/><text x="${width / 2}" y="${height / 2}" text-anchor="middle" dominant-baseline="middle" font-family="Inter, Arial, sans-serif" font-size="${fontSize}" font-weight="600" fill="#f4f4f5">${label}</text></svg>`;

  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function storyBadgeDataUrl(label: string, accent: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="90" height="20" viewBox="0 0 90 20"><rect width="90" height="20" rx="4" fill="${accent}"/><text x="45" y="13" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="11" font-weight="600" fill="#ffffff">${label}</text></svg>`;

  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function storySvgUrlTransform(url: string): string {
  return url.startsWith("data:image/svg+xml;") ? url : "";
}

const BASICS_MARKDOWN = `# Heading 1

## Heading 2

### Heading 3

A paragraph with **bold**, *italic*, ~~strikethrough~~, and \`inline code\`.
Links render with an underline: [Anthropic](https://www.anthropic.com).

> Block quotes carry a left rail and muted text for emphasis or pulled-out
> commentary.

---

Text after the horizontal rule.`;

const FRONTMATTER_MARKDOWN = `---
title: Prompt Plus Menu
status: In review
owner: design-systems
updated: 2026-06-15
tags: spec, command-menu, ui
---

# Prompt Plus Menu

The **prompt-plus menu** opens when you type \`/\` in the promptbox, offering
inline skill and command completions.`;

const LISTS_MARKDOWN = `Unordered:

- First item
- Second item with **emphasis**
- Third item

Ordered:

1. Step one
2. Step two
3. Step three

Nested:

- Outer item
  - Inner item
  - Inner item with a [link](https://example.com)
    - Deeply nested
- Outer item

GFM task list:

- [x] Render markdown
- [x] Highlight code blocks
- [ ] Inline math support`;

const CODE_MARKDOWN = `Inline \`useMemo\` and \`useCallback\` for memoisation.

Fenced blocks are syntax-highlighted and carry a language label, a wrap toggle, and a copy button:

\`\`\`ts
import { useMemo } from "react";

// Doubles a value, memoised.
export function useDoubled(value: number) {
  return useMemo(() => value * 2, [value]);
}
\`\`\`

Non-JavaScript languages highlight via presets (Python shown here):

\`\`\`python
def fib(n: int) -> int:
    return n if n < 2 else fib(n - 1) + fib(n - 2)
\`\`\`

Long lines scroll horizontally until you toggle wrap (no language tag):

\`\`\`
$ pnpm exec turbo run typecheck --filter=@omnyo/app --filter=@omnyo/server --filter=@omnyo/host-daemon --filter=@omnyo/cli && echo "all packages clean"
\`\`\``;

const MATH_MARKDOWN = `Inline math sits in the prose, like the mass–energy
relation $$E = mc^2$$ or the quadratic root $$x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$$.

Display math gets its own centered block:

$$
\\int_{-\\infty}^{\\infty} e^{-x^2} \\, dx = \\sqrt{\\pi}
$$

Single dollars stay literal text, so a budget line like $5 to $10 reads as
written. Invalid TeX such as $$\\frac{1}{$$ surfaces a contained error instead of
breaking the document.`;

const MERMAID_MARKDOWN = `A Mermaid flowchart renders as a diagram:

\`\`\`mermaid
flowchart TD
  A[Plan feature] --> B{Needs API change?}
  B -- yes --> C[Update contracts]
  B -- no --> D[Keep it in the app]
  C --> E[Validate]
  D --> E
\`\`\`

Regular code fences still use the code-block renderer:

\`\`\`ts
export const status = "ready";
\`\`\`

A sequence diagram uses the same renderer:

\`\`\`mermaid
sequenceDiagram
  participant User
  participant App
  User->>App: Open README.md
  App-->>User: Rendered preview
\`\`\``;

const INVALID_MERMAID_MARKDOWN = `Invalid Mermaid syntax falls back inside the
same block instead of breaking the whole preview:

\`\`\`mermaid
flowchart TD
  A -->
\`\`\``;

const NARROW_TABLE_MARKDOWN = `Sometimes a table only needs a couple of columns. It sits at the left edge of
the text column — no breakout, nothing fancy.

| Key | Action |
| --- | --- |
| \`⌘ B\` | Toggle |
| \`Esc\` | Close tab |

The paragraph after the table picks up at the same column width.`;

const BREAKOUT_TABLE_MARKDOWN = `When a table is wider than the text column but still fits inside the
container's breakout width, it extends past the column on the right —
spilling into the gutter where the surrounding paragraph isn't reaching.

| Identifier | Origin | Worker host | Status | Last activity | Notes |
| --- | --- | --- | --- | --- | --- |
| \`thr_8f12ab3c\` | claude-code | localhost:3002 | running | 2026-05-11 10:24 | tracked since v1.2.0 |
| \`thr_9d44ee01\` | codex | localhost:3002 | idle | 2026-05-10 22:11 | flagged for replay |
| \`thr_a7b21c89\` | claude-code | localhost:38887 | error | 2026-05-09 13:02 | exited 137 (oom) |

The paragraph below returns to the regular column width, so the contrast
between the breakout table and the text flow is clear.`;

const SCROLLING_TABLE_MARKDOWN = `When the intrinsic table width exceeds even the breakout cap, the wrapper
caps at \`min(1100px, 100cqw − 2rem)\` and the table itself scrolls
horizontally inside it.

| Identifier | Origin | Worker host | Status | Branch | Last activity | Runtime | Tokens in | Tokens out | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| \`thr_8f12ab3c\` | claude-code | localhost:3002 | running | feat/onboarding-flow | 2026-05-11 10:24:01 | claude-opus-4-7 | 184,210 | 22,118 | tracked since v1.2.0 |
| \`thr_9d44ee01\` | codex | localhost:3002 | idle | main | 2026-05-10 22:11:48 | gpt-5 | 91,002 | 6,420 | flagged for replay |
| \`thr_a7b21c89\` | claude-code | localhost:38887 | error | bug/race-on-startup | 2026-05-09 13:02:30 | claude-sonnet-4-6 | 41,778 | 198 | exited 137 (oom) |

Notice the scrollbar inside the wrapper — the surrounding paragraphs stay at
the column width.`;

const PORTRAIT_SHOTS = [
  storyScreenDataUrl({
    accent: "#2563eb",
    height: 844,
    label: "Picker Top",
    width: 390,
  }),
  storyScreenDataUrl({
    accent: "#059669",
    height: 844,
    label: "Scrolled",
    width: 390,
  }),
  storyScreenDataUrl({
    accent: "#d97706",
    height: 844,
    label: "Plan Preview",
    width: 390,
  }),
  storyScreenDataUrl({
    accent: "#7c3aed",
    height: 844,
    label: "Guide",
    width: 390,
  }),
  storyScreenDataUrl({
    accent: "#db2777",
    height: 844,
    label: "Chest",
    width: 390,
  }),
  storyScreenDataUrl({
    accent: "#0891b2",
    height: 844,
    label: "Workout",
    width: 390,
  }),
] as const;

const LANDSCAPE_SHOTS = [
  storyScreenDataUrl({
    accent: "#2563eb",
    height: 720,
    label: "Desktop 1",
    width: 1280,
  }),
  storyScreenDataUrl({
    accent: "#059669",
    height: 720,
    label: "Desktop 2",
    width: 1280,
  }),
  storyScreenDataUrl({
    accent: "#d97706",
    height: 720,
    label: "Desktop 3",
    width: 1280,
  }),
] as const;

const BADGE_SHOTS = [
  storyBadgeDataUrl("build pass", "#16a34a"),
  storyBadgeDataUrl("v1.0.310", "#2563eb"),
  storyBadgeDataUrl("cov 98%", "#0d9488"),
  storyBadgeDataUrl("MIT", "#52525b"),
] as const;

export function Overview() {
  return (
    <StoryCard>
      <StoryRow
        label="basics"
        hint="headings, paragraphs, emphasis, links, blockquote, hr"
      >
        <PreviewStage>
          <MarkdownPreview content={BASICS_MARKDOWN} />
        </PreviewStage>
      </StoryRow>
      <StoryRow
        label="frontmatter"
        hint="a leading --- YAML block renders as a subtle aligned key/value table above the body, not as a code block or hr"
      >
        <PreviewStage>
          <MarkdownPreview content={FRONTMATTER_MARKDOWN} />
        </PreviewStage>
      </StoryRow>
      <StoryRow label="lists" hint="unordered, ordered, nested, GFM task list">
        <PreviewStage>
          <MarkdownPreview content={LISTS_MARKDOWN} />
        </PreviewStage>
      </StoryRow>
      <StoryRow
        label="code"
        hint="inline code, fenced block with language label + copy, fenced without language"
      >
        <PreviewStage>
          <MarkdownPreview content={CODE_MARKDOWN} />
        </PreviewStage>
      </StoryRow>
      <StoryRow
        label="math (LaTeX)"
        hint="inline $$…$$ and display $$ blocks render with KaTeX; single $ stays literal; invalid TeX is contained"
      >
        <PreviewStage>
          <MarkdownPreview content={MATH_MARKDOWN} />
        </PreviewStage>
      </StoryRow>
      <StoryRow
        label="mermaid"
        hint="fenced Mermaid blocks render as diagrams with open, zoom, pan, and source-copy controls"
      >
        <PreviewStage>
          <MarkdownPreview content={MERMAID_MARKDOWN} />
        </PreviewStage>
      </StoryRow>
      <StoryRow
        label="mermaid error"
        hint="invalid Mermaid syntax is contained to the block"
      >
        <PreviewStage>
          <MarkdownPreview content={INVALID_MERMAID_MARKDOWN} />
        </PreviewStage>
      </StoryRow>
      <StoryRow
        label="table — fits in column"
        hint="narrow table sits flush with text, no breakout used"
      >
        <PreviewStage>
          <MarkdownPreview content={NARROW_TABLE_MARKDOWN} />
        </PreviewStage>
      </StoryRow>
      <StoryRow
        label="table — wider than column (breakout)"
        hint="table extends past the text column into the container's right gutter"
      >
        <PreviewStage>
          <MarkdownPreview content={BREAKOUT_TABLE_MARKDOWN} />
        </PreviewStage>
      </StoryRow>
      <StoryRow
        label="table — wider than breakout (scrolls)"
        hint="table caps at the breakout width and scrolls horizontally inside the wrapper"
      >
        <PreviewStage>
          <MarkdownPreview content={SCROLLING_TABLE_MARKDOWN} />
        </PreviewStage>
      </StoryRow>
    </StoryCard>
  );
}

export function ImageGroups() {
  const fourAdjacent = [
    "### Live iPhone Screenshots",
    `![Picker Top](${PORTRAIT_SHOTS[0]})`,
    `![Scrolled](${PORTRAIT_SHOTS[1]})`,
    `![Plan Preview](${PORTRAIT_SHOTS[2]})`,
    `![Guide](${PORTRAIT_SHOTS[3]})`,
  ].join("\n");

  const fourBlankSeparated = [
    `![Picker Top](${PORTRAIT_SHOTS[0]})`,
    `![Scrolled](${PORTRAIT_SHOTS[1]})`,
    `![Plan Preview](${PORTRAIT_SHOTS[2]})`,
    `![Guide](${PORTRAIT_SHOTS[3]})`,
  ].join("\n\n");

  const twoLandscape = LANDSCAPE_SHOTS.slice(0, 2)
    .map((src, index) => `![Desktop ${index + 1}](${src})`)
    .join("\n");

  const threeLandscape = LANDSCAPE_SHOTS.map(
    (src, index) => `![Desktop ${index + 1}](${src})`,
  ).join("\n");

  const sixPortrait = PORTRAIT_SHOTS.map(
    (src, index) => `![Shot ${index + 1}](${src})`,
  ).join("\n");

  const mixedShapes = [
    `![Desktop](${LANDSCAPE_SHOTS[0]})`,
    `![Mobile](${PORTRAIT_SHOTS[0]})`,
  ].join("\n");

  const badges = BADGE_SHOTS.map(
    (src, index) => `![Badge ${index + 1}](${src})`,
  ).join(" ");

  const threePortrait = PORTRAIT_SHOTS.slice(0, 3)
    .map((src, index) => `![Bubble ${index + 1}](${src})`)
    .join("\n");

  return (
    <StoryCard>
      <StoryRow
        label="4 portrait (adjacent lines)"
        hint="4 phone screenshots sit side-by-side on one row"
      >
        <PreviewStage>
          <div data-story-case="portrait-4-adjacent">
            <MarkdownPreview
              content={fourAdjacent}
              urlTransform={storySvgUrlTransform}
            />
          </div>
        </PreviewStage>
      </StoryRow>
      <StoryRow
        label="4 portrait (blank lines)"
        hint="blank-line-separated image paragraphs group into the same row"
      >
        <PreviewStage>
          <div data-story-case="portrait-4-blank">
            <MarkdownPreview
              content={fourBlankSeparated}
              urlTransform={storySvgUrlTransform}
            />
          </div>
        </PreviewStage>
      </StoryRow>
      <StoryRow label="2 landscape" hint="2 wide screenshots share 2 columns">
        <PreviewStage>
          <div data-story-case="landscape-2">
            <MarkdownPreview
              content={twoLandscape}
              urlTransform={storySvgUrlTransform}
            />
          </div>
        </PreviewStage>
      </StoryRow>
      <StoryRow label="3 landscape" hint="3 wide screenshots share 3 columns">
        <PreviewStage>
          <div data-story-case="landscape-3">
            <MarkdownPreview
              content={threeLandscape}
              urlTransform={storySvgUrlTransform}
            />
          </div>
        </PreviewStage>
      </StoryRow>
      <StoryRow
        label="6 portrait"
        hint="4 per row on desktop wrapping cleanly to 4+2"
      >
        <PreviewStage>
          <div data-story-case="portrait-6">
            <MarkdownPreview
              content={sixPortrait}
              urlTransform={storySvgUrlTransform}
            />
          </div>
        </PreviewStage>
      </StoryRow>
      <StoryRow
        label="mixed shapes"
        hint="landscape and portrait images preserve natural aspect ratios"
      >
        <PreviewStage>
          <div data-story-case="mixed-2">
            <MarkdownPreview
              content={mixedShapes}
              urlTransform={storySvgUrlTransform}
            />
          </div>
        </PreviewStage>
      </StoryRow>
      <StoryRow
        label="4 small badges"
        hint="intrinsic small images keep their natural dimensions"
      >
        <PreviewStage>
          <div data-story-case="badges-4">
            <MarkdownPreview
              content={badges}
              urlTransform={storySvgUrlTransform}
            />
          </div>
        </PreviewStage>
      </StoryRow>
      <StoryRow
        label="single standalone portrait"
        hint="single image keeps natural aspect without stretching to 16:9"
      >
        <PreviewStage>
          <div data-story-case="portrait-1">
            <MarkdownPreview
              content={`![Single](${PORTRAIT_SHOTS[0]})`}
              urlTransform={storySvgUrlTransform}
            />
          </div>
        </PreviewStage>
      </StoryRow>
      <StoryRow
        label="user bubble (w-fit)"
        hint="shrink-wrapped user message bubble expands around grouped images"
      >
        <PreviewStage>
          <div
            data-story-case="user-bubble"
            className="ml-auto w-fit max-w-[70%] rounded-2xl border border-border-seam bg-surface-recessed px-4 py-2.5"
          >
            <MarkdownPreview
              content={threePortrait}
              urlTransform={storySvgUrlTransform}
            />
          </div>
        </PreviewStage>
      </StoryRow>
      <StoryRow
        label="narrow column (350px)"
        hint="narrow container respects 8rem minimum slot width"
      >
        <PreviewStage>
          <div
            data-story-case="narrow-350"
            className="w-[350px] max-w-full rounded-lg border border-border p-3"
          >
            <MarkdownPreview
              content={fourAdjacent}
              urlTransform={storySvgUrlTransform}
            />
          </div>
        </PreviewStage>
      </StoryRow>
    </StoryCard>
  );
}
