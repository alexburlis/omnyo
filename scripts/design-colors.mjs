import { TEST_FILE, THEME } from "./design-system-inventory.mjs";

const paletteSources = new Set([
  THEME,
  "apps/app/src/components/ui/markdown-code-highlight.css",
  "apps/app/src/lib/themes/catppuccin.ts",
  "apps/app/src/lib/themes/dracula.ts",
  "apps/app/src/lib/themes/gruvbox.ts",
  "apps/app/src/lib/themes/nord.ts",
  "apps/app/src/lib/themes/solarized.ts",
  "apps/desktop/src/desktop-dialog-accent.ts",
  "apps/desktop/src/desktop-document-theme.ts",
  "apps/mobile/src/theme/android-overrides.css",
  "apps/mobile/src/theme/mobile-overrides.css",
  "apps/mobile/src/theme/theme.native.ts",
  "packages/domain/src/code-themes/dracula-light.ts",
  "packages/domain/src/code-themes/nord-light.ts",
]);

const sourceRoots = [
  "apps/app/src/",
  "apps/desktop/src/",
  "apps/mobile/app/",
  "apps/mobile/src/",
  "apps/mobile/plugins/",
  "packages/",
  "plugins/",
  "standalone-plugins/",
];

const entryPoints = new Set([
  "apps/app/index.html",
  "apps/mobile/app.config.js",
  "apps/mobile/app.json",
  "apps/mobile/global.css",
]);

function isDesignSource(file) {
  return (
    entryPoints.has(file) ||
    (sourceRoots.some((root) => file.startsWith(root)) &&
      /\.(?:[cm]?[jt]sx?|css|scss|html|swift|kt)$/u.test(file) &&
      !TEST_FILE.test(file) &&
      !/(?:\/__tests__\/|\/story-fixtures\.|\.d\.ts$)/u.test(file))
  );
}

const HEX = /(?<![\w&])#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})\b/giu;

const COLOR_FUNCTION =
  /\b(?:rgba?|hsla?|oklch|oklab|lch|lab|hwb|color)\(\s*(?=[-+\d.]|(?:display-p3|srgb|rec2020|xyz)\b)(?:[^(){};]|\([^()]*\)|\$\{[^}]*\})*\)/giu;

const UTILITY =
  /\b(?:bg|text|border|stroke|fill|shadow|ring|outline|decoration|from|via|to|divide|accent|caret|placeholder)-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})\b(?:\/\d+)?/gu;

const NAMED =
  /(?:--[\w-]+|\b(?:color|background(?:-color)?|backgroundColor|fill|stroke|border(?:-color)?|outline|box-shadow|fillStyle|strokeStyle))\s*[:=]\s*["']?(?:[\d.]+px\s+(?:solid|dashed|dotted)\s+)?(black|white|red|green|blue|yellow|orange|purple|pink|brown|gr[ae]y|lime|cyan|magenta|teal|navy|silver|maroon|aqua|fuchsia|olive|rebeccapurple)\b(?!-)/giu;

function blank(match) {
  return match.replace(/[^\n]/gu, " ");
}

function colorSites(file, source) {
  if (paletteSources.has(file)) return [];

  let text = source;

  if (file.endsWith(".css") || file.endsWith(".scss"))
    text = text.replace(
      /(?:^|[;{])\s*(?:-webkit-)?mask(?:-image)?\s*:[^;{}]+(?=;|\})/gmu,
      blank,
    );

  if (file === "plugins/theme-preview/server.ts")
    text = text
      .replace(/const BUILTIN_PALETTES\b[\s\S]*?^\];/mu, blank)
      .replace(
        /const CUSTOM_DARK_BASE = makeBuiltinSwatch\("dark", \{[\s\S]*?^\}\);/mu,
        blank,
      );

  if (file === "packages/shared-ui/src/components/ui/design-tokens.ts")
    text = text.replace(
      /export const ONYX_PALETTE = \{[\s\S]*?^\} as const;/mu,
      blank,
    );

  const sites = [];

  for (const pattern of [HEX, COLOR_FUNCTION, UTILITY, NAMED]) {
    for (const match of text.matchAll(pattern)) {
      const color = (match[1] ?? match[0]).replace(/\s+/gu, " ");

      sites.push({
        color,
        line: text.slice(0, match.index).split("\n").length,
      });
    }
  }

  return sites;
}

const platformFallbacks = {
  "apps/app/index.html": "#ffffff|#0e0e10|#ffffff",
  "apps/mobile/app.json": "#FFFFFF|#ffffff|#000000|#0e0e10|#000000",
  "apps/mobile/plugins/with-selection-accent.js": "#0b57d0|#a8c7fa",
  "apps/mobile/src/screens/settings/settings-badges.ts":
    "#8e8e93|#8e8e93|#007aff",
  "apps/mobile/src/screens/shell/RouteErrorBoundary.tsx":
    "#ffffff|#000000|#666666|#0066d6|#111111|#ffffff|#000000|#ffffff|#8c8c8c|#0a84ff|#f2f2f2|#000000|#111111",
  "apps/mobile/src/theme/scrim.ts": "#000000",
  "apps/mobile/src/ui/Grouped.tsx": "#ffffff",
  "apps/mobile/src/ui/icon-map.ts": "#ffffff",
};

const brandAndData = {
  "apps/app/src/components/onboarding/onboarding-brand.css":
    "#ff4f17|oklch(0.67 0.22 35.9)|oklch(0.704 0.192 37.1)",
  "apps/app/src/components/onboarding/onboarding-intro.css": "#ff4f17",
  "apps/app/src/components/sidebar/ProjectFace.tsx":
    "oklch(0.62_0.12_var(--omnyo-project-hue))",
  "apps/app/src/components/sidebar/useProjectIcon.ts":
    "oklch(0.62 0.12 ${projectMonogramHue(projectId)})",
  "apps/app/src/lib/favicon-color-preference.ts":
    "#e5484d|#f76b15|#ffba18|#30a46c|#12a594|#0090ff|#8e4ec6|#d6409f|#e00000",
  "plugins/inline-vis/frame.ts":
    "#0d9488|#d97706|#9333ea|#e11d48|#65a30d|#2dd4bf|#fbbf24|#c084fc|#fb7185|#a3e635",
  "plugins/provider-acp-next/src/known-agents.ts":
    "#111827|#F5F5F5|#2563EB|#2563EB|#9333EA|#9333EA|#111827|#F5F5F5",
  "plugins/provider-claude-code/server.ts": "#D97757|#D97757",
  "plugins/provider-pi/src/declaration.ts": "#6D5DFB|#6D5DFB",
  "plugins/tasks/cli/seed.ts": "blue|orange",
  "plugins/team-chat/app/depth.ts":
    "oklch(0.72 0.14 ${hue})|oklch(0.62 0.15 ${hue})|oklch(0.7 0.13 ${hue})",
  "standalone-plugins/canvas/app.css":
    "oklch(0.54 0.13 255)|oklch(0.55 0.09 192)|oklch(0.54 0.15 298)|oklch(0.57 0.15 12)|oklch(0.62 0.13 68)|" +
    "oklch(0.77 0.11 252)|oklch(0.8 0.09 190)|oklch(0.77 0.12 298)|oklch(0.77 0.12 12)|oklch(0.84 0.11 78)",
  "standalone-plugins/canvas/components/edges-canvas.ts":
    "#71717a|rgba(128, 128, 128, 0.35)",
  "standalone-plugins/canvas/components/grid-canvas.ts": "#888888",
};

const mediaAndQrCodes = {
  "apps/app/src/components/promptbox/AttachmentPreview.tsx":
    "text-white|bg-black/55|bg-black/70|text-white|bg-black/55|bg-black/70",
  "apps/app/src/components/secondary-panel/FilePreview.tsx": "bg-black",
  "apps/app/src/components/settings/MobileAppSection.tsx": "bg-white",
  "packages/shared-ui/src/components/ui/image-lightbox.tsx":
    "bg-black/95|bg-black/35|text-white/60|bg-black/45|text-white|bg-black/60|text-white|bg-black/45|" +
    "text-white|bg-black/60|text-white|text-white|bg-black/45|text-white|bg-black/60|text-white",
  "packages/shared-ui/src/components/ui/media-surface.tsx":
    "bg-black/45|text-white",
  "packages/shared-ui/src/components/ui/video-preview.tsx":
    "bg-black/75|text-white|bg-black/95|text-white|text-white|bg-black/45|text-white",
  "packages/shared-ui/src/components/ui/zoomable-image.tsx":
    "bg-black/75|text-white|text-white",
  "plugins/connect/app.tsx": "bg-white",
  "plugins/docs/app.tsx": "bg-white|white",
  "plugins/tasks/views/detail/attachments.tsx":
    "bg-black/55|text-white|bg-black/70",
  "standalone-plugins/report-bug/app.tsx":
    "from-black/80|via-black/45|text-white|bg-black/65|text-white|bg-black/65|text-white|bg-black/40",
  "standalone-plugins/report-bug/src/redacted-screenshot.ts":
    "#f8f9fb|#0b0d11|#0e1015|#f5f7fa|#151821|#eaeef4|#181c26|#e3e8f0|#1a1f2b|#ffffff|" +
    "rgba(136,144,158,0.34)|rgba(136,144,158,0.28)|rgba(136,144,158,0.1)|rgba(136,144,158,0.22)|" +
    "rgba(0, 0, 0, 0)|rgba(0, 0, 0, 0)|rgba(255,255,255,0.1)|rgba(15,23,42,0.12)|" +
    "rgba(148,163,184,0.22)|rgba(71,85,105,0.18)|rgba(226,232,240,0.7)|rgba(30,41,59,0.7)",
  "standalone-plugins/self-improvement/screenshot.ts":
    "rgba(0, 0, 0, 0)|rgba(127,127,127,.23)",
};

const masksAndComputedColorChecks = {
  "apps/app/src/components/ui/glass-lens.tsx": "#fff",
  "apps/app/src/components/plugin/FooterStatusLine.tsx": "#000|#000|#000|#000",
  "apps/app/src/hooks/useTheme.ts": "rgba(0, 0, 0, 0)",
  "packages/shared-ui/src/components/ui/chart.tsx": "#ccc|#fff|#ccc|#ccc|#fff",
  "plugins/theme-preview/theme-utils.ts": "rgb(255, 255, 255)",
  "standalone-plugins/chat-topics/components/shared-chat-spinners.tsx":
    "rgba(0, 0, 0, 0)",
};

const samplesAndFixtures = {
  "plugins/browser-automation/smoke-visuals.ts":
    "rgb(255,0,0)|rgb(255,0,0)|white",
  "plugins/plugin-api-docs/src/wireframes.tsx": "bg-black/40",
  "plugins/theme-preview/mock-frame.tsx":
    "#1d1d1d|#070707|#1d1d1d|rgba(127,127,127,.05)|rgba(127,127,127,.05)|rgba(47,180,255,.20)|rgba(47,180,255,.20)|rgba(0,0,0,.25)",
};

const exceptions = {
  ...platformFallbacks,
  ...brandAndData,
  ...mediaAndQrCodes,
  ...masksAndComputedColorChecks,
  ...samplesAndFixtures,
};

function desktopIssues(file, source) {
  const issues = [];

  const text =
    file === "apps/desktop/src/loopback-outbox-recovery.ts"
      ? source.replace("<!doctype html><html><body></body></html>", "")
      : source;

  const documents = [
    ...text.matchAll(
      /<!doctype\s+html[^>]*>\s*(?:<html\b[^>]*>)?|<html\b[^>]*>|(?<=["'`])\s*<(?:style|body)\b/giu,
    ),
  ];

  if (file.endsWith(".html") && !documents.length) documents.push({ index: 0 });

  for (const [index, document] of documents.entries()) {
    const html = text
      .slice(document.index, documents[index + 1]?.index)
      .split(/<\/html>/iu, 1)[0];

    const styles = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/giu)];

    if (
      !styles.some((style) => /\$\{\s*desktopDocumentCss\s*\(/u.test(style[1]))
    ) {
      const line = text.slice(0, document.index).split("\n").length;

      issues.push(
        `${file}:${line}: include desktopDocumentCss in this document's style`,
      );
    }
  }

  return issues;
}

export function fileIssues(file, source) {
  if (!isDesignSource(file)) return [];

  const text = source.replace(/\/\*[\s\S]*?\*\/|^[ \t]*\/\/.*$/gmu, blank);

  const issues = file.startsWith("apps/desktop/src/")
    ? desktopIssues(file, text)
    : [];

  const allowed = exceptions[file]?.split("|") ?? [];

  for (const { color, line } of colorSites(file, text)) {
    const index = allowed.indexOf(color);

    if (index === -1)
      issues.push(`${file}:${line}: use a theme token for ${color}`);
    else allowed.splice(index, 1);
  }

  if (allowed.length)
    issues.push(`${file}: remove stale exceptions for ${allowed.join(", ")}`);

  return issues;
}

export function designIssues(files, read) {
  const sources = new Set(files.filter(isDesignSource));
  const issues = [];

  for (const file of sources) issues.push(...fileIssues(file, read(file)));

  for (const file of Object.keys(exceptions)) {
    if (!sources.has(file))
      issues.push(`${file}: remove stale color exceptions`);
  }

  return issues;
}
