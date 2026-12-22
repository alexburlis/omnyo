import { parseDirectiveAttributeBody } from "./directive-attributes";
import {
  FRAME_MAX_HEIGHT,
  FRAME_MIN_HEIGHT,
  MAX_FENCE_CHARACTERS,
} from "./frame";
import { requireRelativePreviewFile } from "./preview-path";
import { parseReply, REPLY_LANGUAGE } from "./reply-spec";

export type InlineVisProblem = {
  severity: "error" | "warning";
  line: number;
  message: string;
};

export type InlineVisReport = {
  fences: number;
  directives: number;
  problems: InlineVisProblem[];
};

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;

const DIRECTIVE_LINE = /^\s*::inline-vis(?:\{(.*)\}|\[(.*)\])\s*$/;

const RESOURCE_ATTRIBUTE =
  /<(script|img|source|video|audio|track|link|input|image|use)\b[^>]*?\s(src|href|xlink:href|poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;

const SCRIPT_BODY =
  /(<script(?=[\t\n\f\r />])[^>]*>)[\s\S]*?(<\/script(?=[\t\n\f\r />])(?:[^"'<>]|"[^"]*"|'[^']*')*>)/gi;

const SCRIPT_END = /<\/script(?=[\t\n\f\r />])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;

const CSS_URL =
  /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)|@import\s+(?:"([^"]*)"|'([^']*)')/gi;

const BLOCKED_PATTERNS: readonly [
  RegExp,
  InlineVisProblem["severity"],
  string,
][] = [
  [
    /\bfetch\s*\(|\bXMLHttpRequest\b|\bnew\s+WebSocket\b|\bnew\s+EventSource\b|\bsendBeacon\s*\(/,
    "error",
    "Network requests (fetch, XHR, WebSocket, EventSource, beacons) are blocked in the frame. Embed the data in the page.",
  ],
  [
    /\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b|\bdocument\.cookie\b/,
    "error",
    "Storage and cookies throw in the frame's opaque origin. Keep state in variables.",
  ],
  [
    /<(?:iframe|frame|object|embed)\b/i,
    "error",
    "Nested frames, objects and embeds are blocked in the frame.",
  ],
  [
    /(?:^|[\s;{}>])(?:html|body)\s*(?:,\s*(?:html|body)\s*)?\{[^}]*\b(?:min-)?height\s*:\s*(?:100(?:vh|dvh|svh|lvh|%))/i,
    "warning",
    "A viewport-based height on html or body makes the frame chase its own size. Let the content set the height.",
  ],
  [
    /\b(?:window\.)?(?:alert|confirm|prompt)\s*\(/,
    "warning",
    "alert, confirm and prompt are blocked in the frame. Show the message in the page.",
  ],
  [
    /\bwindow\.open\s*\(/,
    "warning",
    "Pop-ups are blocked. Use an https link; Omnyo opens it in a browser tab when clicked.",
  ],
  [
    /<form\b/i,
    "warning",
    "Forms never submit in the frame. Handle the submit event in a script and call preventDefault.",
  ],
];

function resourceProblem(url: string): string | null {
  const value = url.trim();

  if (
    value.length === 0 ||
    value.includes("${") ||
    /^(?:https:|data:|blob:|#|javascript:|about:)/i.test(value)
  ) {
    return null;
  }

  if (/^http:/i.test(value)) {
    return `Plain http resources are blocked: ${value}. Use https:// or inline it.`;
  }

  if (value.startsWith("//")) {
    return `Protocol-relative resources are ambiguous in the frame: ${value}. Write https:// explicitly.`;
  }

  return `A fenced page has no sibling files, so ${value} cannot load. Inline it, use a data: URL, or an https:// URL.`;
}

function checkPage(body: string, line: number, problems: InlineVisProblem[]) {
  if (body.trim().length === 0) {
    problems.push({
      severity: "error",
      line,
      message: "The block is empty, so the reader sees an empty code block.",
    });

    return;
  }

  if (body.length > MAX_FENCE_CHARACTERS) {
    problems.push({
      severity: "error",
      line,
      message: `The page is ${body.length} characters, over the ${MAX_FENCE_CHARACTERS}-character limit; the reader sees its source instead. Shrink it or show a file with ::inline-vis{file="…"}.`,
    });
  }

  const markup = body.replace(SCRIPT_BODY, "$1$2");
  const opened = markup.match(/<script(?=[\t\n\f\r />])/gi)?.length ?? 0;
  const closed = markup.match(SCRIPT_END)?.length ?? 0;

  if (opened !== closed) {
    problems.push({
      severity: "error",
      line,
      message:
        "Opening and closing <script> tags do not match. The fence probably closed early; open and close it with four backticks when the page contains three.",
    });
  }

  const seen = new Set<string>();

  const report = (severity: InlineVisProblem["severity"], message: string) => {
    if (seen.has(message)) return;
    seen.add(message);
    problems.push({ severity, line, message });
  };

  for (const match of markup.matchAll(RESOURCE_ATTRIBUTE)) {
    const tag = (match[1] ?? "").toLowerCase();
    const url = match[3] ?? match[4] ?? match[5] ?? "";

    if (
      tag === "link" &&
      !/\brel\s*=\s*["']?(?:stylesheet|preload|modulepreload|icon)/i.test(
        match[0],
      )
    ) {
      continue;
    }

    const problem = resourceProblem(url);

    if (problem !== null) report("error", problem);
  }

  for (const match of markup.matchAll(CSS_URL)) {
    const url = match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5] ?? "";
    const problem = resourceProblem(url);

    if (problem !== null) report("error", problem);
  }

  for (const [pattern, severity, message] of BLOCKED_PATTERNS) {
    if (pattern.test(body)) report(severity, message);
  }
}

function checkDirective(
  body: string,
  line: number,
  problems: InlineVisProblem[],
) {
  const attributes = parseDirectiveAttributeBody(body, true);

  if (attributes === null) {
    problems.push({
      severity: "error",
      line,
      message:
        'The directive\'s attributes cannot be read. Write ::inline-vis{file="charts/out.html"} with quoted values.',
    });

    return;
  }

  const file = attributes.file;

  if (file === undefined || file.trim().length === 0) {
    problems.push({
      severity: "error",
      line,
      message:
        'The directive needs a file, e.g. ::inline-vis{file="demo.html"}.',
    });
  } else {
    try {
      requireRelativePreviewFile(file);
    } catch (error) {
      problems.push({
        severity: "error",
        line,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const source = attributes.source;

  if (
    source !== undefined &&
    source !== "workspace" &&
    source !== "thread-storage"
  ) {
    problems.push({
      severity: "error",
      line,
      message: `source must be workspace or thread-storage, got ${JSON.stringify(source)}.`,
    });
  }

  const height = attributes.height;

  if (
    height !== undefined &&
    !(
      /^\d+$/.test(height.trim()) &&
      Number(height) >= FRAME_MIN_HEIGHT &&
      Number(height) <= FRAME_MAX_HEIGHT
    )
  ) {
    problems.push({
      severity: "error",
      line,
      message: `height must be a whole number of pixels from ${FRAME_MIN_HEIGHT} to ${FRAME_MAX_HEIGHT}, got ${JSON.stringify(height)}.`,
    });
  }
}

export function validateInlineVis(markdown: string): InlineVisReport {
  const lines = markdown.split(/\r?\n/);
  const problems: InlineVisProblem[] = [];
  let fences = 0;
  let directives = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const text = lines[index] ?? "";
    const open = FENCE_OPEN.exec(text);

    if (open !== null) {
      const marker = open[1] ?? "```";
      const info = (open[2] ?? "").trim();

      if (marker.startsWith("`") && info.includes("`")) continue;
      const language = info.split(/\s+/, 1)[0].toLowerCase();

      const close = new RegExp(
        `^ {0,3}${marker[0] === "`" ? "`" : "~"}{${marker.length},}\\s*$`,
      );

      let end = index + 1;

      while (end < lines.length && !close.test(lines[end] ?? "")) end += 1;

      if (language === "inline-vis" || language === REPLY_LANGUAGE) {
        fences += 1;
        const line = index + 1;

        if (info.toLowerCase() !== language) {
          problems.push({
            severity: "warning",
            line,
            message: `An ${language} fence takes no attributes; text after the language is ignored.`,
          });
        }

        if (end >= lines.length) {
          problems.push({
            severity: "error",
            line,
            message: `The fence never closes, so the reader sees raw code. Close it with ${marker} on its own line.`,
          });
        }

        const body = lines.slice(index + 1, end).join("\n");

        if (language === REPLY_LANGUAGE) {
          const result = parseReply(body);

          if (!result.ok)
            problems.push({ severity: "error", line, message: result.error });
          index = end;
          continue;
        }

        checkPage(body, line, problems);

        for (let inner = index + 1; inner < end; inner += 1) {
          if (/^\s*::inline-vis\b/.test(lines[inner] ?? "")) {
            problems.push({
              severity: "error",
              line: inner + 1,
              message:
                "A directive inside an inline-vis fence is HTML text, not a directive. Put ::inline-vis{…} outside any fence.",
            });
          }
        }
      }

      index = end;
      continue;
    }

    if (!text.includes("::inline-vis")) continue;
    const directive = DIRECTIVE_LINE.exec(text);

    if (directive === null) {
      problems.push({
        severity: "error",
        line: index + 1,
        message:
          'Write the directive alone on its own line as ::inline-vis{file="…"}; inline or partial directives stay literal text.',
      });
      continue;
    }

    directives += 1;
    checkDirective(directive[1] ?? directive[2] ?? "", index + 1, problems);
  }

  return { fences, directives, problems };
}

export function formatInlineVisReport(report: InlineVisReport): string {
  if (report.fences === 0 && report.directives === 0) {
    return report.problems.length === 0
      ? "No inline-vis fence or directive found."
      : report.problems
          .map(
            (problem) =>
              `${problem.severity} (line ${problem.line}): ${problem.message}`,
          )
          .join("\n");
  }

  const checked = [
    report.fences > 0
      ? `${report.fences} fence${report.fences === 1 ? "" : "s"}`
      : "",
    report.directives > 0
      ? `${report.directives} directive${report.directives === 1 ? "" : "s"}`
      : "",
  ]
    .filter((part) => part.length > 0)
    .join(" and ");

  if (report.problems.length === 0) return `Checked ${checked}: no problems.`;

  const errors = report.problems.filter(
    (problem) => problem.severity === "error",
  ).length;

  return [
    `Checked ${checked}: ${errors} error${errors === 1 ? "" : "s"}, ${report.problems.length - errors} warning${report.problems.length - errors === 1 ? "" : "s"}. Fix every error before sending.`,
    ...report.problems.map(
      (problem) =>
        `${problem.severity} (line ${problem.line}): ${problem.message}`,
    ),
  ].join("\n");
}
