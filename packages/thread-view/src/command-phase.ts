import { extractShellCommandFromString } from "./tool-call-parsing.js";

export type CommandPhase = "investigate" | "build" | "test" | "ship";

const PM = String.raw`(?:pnpm|npm|yarn|bun)`;

const PM_FLAGS = String.raw`(?:(?:-r|--recursive|-w|--workspace-root|(?:--filter|-F|-C|--dir)(?:=|\s+)\S+)\s+)*`;

const RUNNER = String.raw`(?:(?:npx|bunx|pnpm\s+(?:exec|dlx)|yarn(?:\s+dlx)?)\s+)?`;

const COMMAND_PATTERNS: readonly [CommandPhase, readonly RegExp[]][] = [
  [
    "ship",
    [
      /^git\s+(?:push|commit|tag|merge|cherry-pick)\b/u,
      /^gh\s+(?:pr\s+(?:create|merge|ready)|release\s+(?:create|upload|edit)|workflow\s+run)\b/u,
      new RegExp(
        String.raw`^${PM}\s+(?:run\s+)?private:(?:web|ship)\b(?!.*--prepare)`,
        "u",
      ),
      /^(?:omnyo|bb)\s+(?:updates\s+(?:web|app)\s+(?:apply|rollback)|plugin\s+(?:reload|install|update|publish))\b/u,
      /^(?:\S*\/)?coolify-api\b/u,
      new RegExp(String.raw`^${PM}\s+publish\b`, "u"),
      /^(?:vercel|netlify)\b.*(?:\bdeploy\b|--prod\b)/u,
      /^wrangler\s+(?:deploy|publish|pages\s+deploy|versions\s+deploy)\b/u,
      /^(?:fly|flyctl)\s+deploy\b/u,
      /^fastlane\b/u,
      /^xcrun\s+(?:altool|notarytool\s+submit)\b/u,
      /^docker\s+push\b/u,
      /^(?:kubectl\s+apply|terraform\s+apply|helm\s+(?:install|upgrade)|firebase\s+deploy|eas\s+(?:submit|update))\b/u,
    ],
  ],
  [
    "test",
    [
      new RegExp(
        String.raw`^${RUNNER}turbo\s+(?:run\s+)?(?:test|typecheck|lint|check|format:check)(?::[\w:-]+)?\b`,
        "u",
      ),
      new RegExp(
        String.raw`^${PM}\s+${PM_FLAGS}(?:run\s+)?(?:test|tests|typecheck|lint|check|verify|e2e|format:check)(?::[\w:-]+)?\b`,
        "u",
      ),
      new RegExp(
        String.raw`^${RUNNER}(?:vitest|jest|mocha|ava|playwright\s+test|eslint|oxlint|knip|tsc\b.*--noEmit|biome\s+(?:check|lint|ci)|prettier\b.*--check|oxfmt\b.*--check)\b`,
        "u",
      ),
      /^(?:python3?\s+-m\s+)?(?:pytest|mypy|ruff|pyright|flake8)\b/u,
      /^(?:go\s+(?:test|vet)|cargo\s+(?:test|check|clippy|nextest)|swift\s+test|(?:bun|deno)\s+test|(?:make|just)\s+(?:test|check|lint|ci))\b/u,
      /^xcodebuild\b.*\btest(?:-without-building)?\b/u,
      /^(?:rspec|phpunit|ctest|shellcheck)\b/u,
      /^tldr\s+diagnostics\b/u,
    ],
  ],
  [
    "build",
    [
      new RegExp(
        String.raw`^${RUNNER}turbo\s+(?:run\s+)?build(?::[\w:-]+)?\b`,
        "u",
      ),
      new RegExp(
        String.raw`^${PM}\s+${PM_FLAGS}(?:install|i|add|remove|rm|update|up|ci|format|codegen|generate|(?:run\s+)?build(?::[\w:-]+)?)\b`,
        "u",
      ),
      new RegExp(
        String.raw`^${PM}\s+(?:run\s+)?private:(?:web|ship)\b.*--prepare`,
        "u",
      ),
      new RegExp(
        String.raw`^${RUNNER}(?:(?:vite|tsup|esbuild|rollup|webpack|next)\s+build|tsc|prettier|oxfmt|biome\s+format)\b`,
        "u",
      ),
      /^(?:cargo|go|swift)\s+build\b/u,
      /^(?:xcodebuild|make|cmake|ninja|gradle|\.\/gradlew|mvn)\b/u,
      /^(?:omnyo|bb)\s+plugin\s+(?:build|new|types)\b/u,
      /^git\s+(?:add|apply|mv|rm|checkout|switch|restore|stash|rebase|worktree\s+add)\b/u,
      /^(?:mkdir|mv|cp|rm|touch|chmod|ln|patch)\b/u,
      /^(?:sed\s+(?:-\S+\s+)*-i|perl\s+-\S*i)/u,
      /^drizzle-kit\s+generate\b/u,
      /^(?:pip3?|uv|poetry|brew)\s+(?:install|add|sync)\b/u,
    ],
  ],
  [
    "investigate",
    [
      /^git\s+(?:status|diff|log|show|blame|branch|rev-parse|ls-files|ls-tree|grep|remote|describe|reflog|fetch)\b/u,
      /^gh\s+(?:(?:pr|issue|run|release|repo)\s+(?:view|list|status|checks|diff|watch)|api)\b/u,
      /^(?:cat|head|tail|less|nl|wc|ls|tree|find|fd|rg|grep|ag|jq|yq|stat|file|du|df|which|pwd|ps|lsof|env-names|tldr|bat|diff|cmp|sqlite3|curl|wget|op-meta|sed\s+-n)\b/u,
      /^(?:omnyo|bb)\s+(?:thread|threads|project|provider|status|logs?|diagnostics|guide|machine|settings)\b/u,
    ],
  ],
];

const COMMAND_RANK: Record<CommandPhase, number> = {
  investigate: 1,
  build: 2,
  test: 3,
  ship: 4,
};

const TRIVIAL_SETUP_PATTERN =
  /^(?:cd|sleep|echo|printf|true|false|set|export|source|\.|:)(?:\s|$)/u;

const WRAPPER_PREFIX_PATTERN =
  /^(?:(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)|sudo|time|nohup|env|command|exec|rtk(?:\s+proxy)?|timeout\s+\S+)\s+)+/u;

const SHELL_ENV_OR_WRAPPER_NO_COMMAND_PATTERN =
  /^(?:(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)|sudo|time|nohup|env|exec|rtk(?:\s+proxy)?|timeout\s+\S+)\s+)+/u;

const SHELL_LOOP_KEYWORD_PREFIX = /^(?:(?:do|then|else|elif)\s+)+/u;

const EXECUTION_FAILURE_OUTPUT_PATTERN =
  /\b(?:command not found|no such file or directory|not a directory|permission denied|syntax error|unrecognized option|unexpected argument|unknown flag|invalid option|usage:)\b/iu;

const NON_ONE_EXIT_OUTPUT_PATTERN =
  /\bexit(?:ed with(?: non-zero status)?)? code\s+(?:[2-9]|\d{2,})\b/iu;

const SEARCH_NO_MATCH_EXECUTABLES = new Set([
  "rg",
  "grep",
  "egrep",
  "fgrep",
  "ag",
  "ack",
]);

const SIMPLE_BENIGN_PROBE_EXECUTABLES = new Set([
  "diff",
  "cmp",
  "test",
  "[",
  "[[",
  "which",
  "type",
  "pgrep",
  "lsof",
]);

const HARMLESS_SEGMENT_EXECUTABLES = new Set([
  "cd",
  "echo",
  "printf",
  "head",
  "tail",
  "wc",
  "sort",
  "uniq",
  "cut",
  "tr",
  "cat",
  "awk",
  "jq",
  "true",
  "sleep",
]);

const SHELL_CONTROL_WORDS = new Set([
  "for",
  "do",
  "done",
  "if",
  "then",
  "elif",
  "else",
  "fi",
  "while",
  "until",
]);

function executableBasename(token: string): string {
  const parts = token.split("/");

  return (parts[parts.length - 1] ?? token).toLowerCase();
}

function splitShellSegmentsQuoteAware(command: string): string[] {
  const segments: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;

    if (quote !== null) {
      current += ch;

      if (ch === "\\" && quote === '"' && i + 1 < command.length) {
        current += command[i + 1]!;
        i += 1;
        continue;
      }

      if (ch === quote) {
        quote = null;
      }

      continue;
    }

    if (ch === "\\") {
      current += ch;

      if (i + 1 < command.length) {
        current += command[i + 1]!;
        i += 1;
      }

      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }

    if (ch === ";" || ch === "\n") {
      segments.push(current);
      current = "";
      continue;
    }

    if (ch === "|" || ch === "&") {
      if (ch === "&" && command[i + 1] === ">") {
        current += "&>";
        i += 1;

        if (command[i + 1] === ">") {
          current += ">";
          i += 1;
        }

        continue;
      }

      if (ch === "&" && i > 0 && command[i - 1] === ">") {
        current += ch;
        continue;
      }

      if (ch === "&" && command[i + 1] === "&") {
        segments.push(current);
        current = "";
        i += 1;
        continue;
      }

      if (ch === "|" && command[i + 1] === "|") {
        segments.push(current);
        current = "";
        i += 1;
        continue;
      }

      if (ch === "|" && i > 0 && command[i - 1] === ">") {
        current += ch;
        continue;
      }

      segments.push(current);
      current = "";
      continue;
    }

    current += ch;
  }

  if (current.length > 0) {
    segments.push(current);
  }

  return segments;
}

function segmentHasDisallowedWriteRedirect(segment: string): boolean {
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;

    if (quote !== null) {
      if (ch === "\\" && quote === '"' && i + 1 < segment.length) {
        i += 1;
        continue;
      }

      if (ch === quote) quote = null;
      continue;
    }

    if (ch === "\\") {
      i += 1;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }

    if (ch === "&" && segment[i + 1] === ">") {
      const rest = segment
        .slice(i + (segment[i + 2] === ">" ? 3 : 2))
        .trimStart();

      if (rest.startsWith("/dev/null") && /^\/dev\/null(?:\s|$)/u.test(rest)) {
        i += segment[i + 2] === ">" ? 2 : 1;
        continue;
      }

      return true;
    }

    if (ch === ">") {
      const prev = i > 0 ? segment[i - 1] : "";
      const prevPrev = i > 1 ? segment[i - 2] : "";

      const isSingleFd =
        (prev === "1" || prev === "2") &&
        (i === 1 || /\s/u.test(prevPrev ?? ""));

      if (segment[i + 1] === "&") {
        const target = segment.slice(i + 2);

        if (
          /^[12](?:\s|$)/u.test(target) &&
          (isSingleFd || prev === "" || /\s/u.test(prev))
        ) {
          i += 2;
          continue;
        }

        return true;
      }

      if (segment[i + 1] === ">" || segment[i + 1] === "|") {
        return true;
      }

      const target = segment.slice(i + 1).trimStart();

      if (/^\/dev\/null(?:\s|$)/u.test(target)) {
        continue;
      }

      return true;
    }
  }

  return false;
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_]/u.test(ch);
}

function isWhitespaceChar(ch: string | undefined): boolean {
  return ch !== undefined && /\s/u.test(ch);
}

function matchHarmlessRedirectEnd(
  segment: string,
  start: number,
): number | null {
  let cursor = start;
  const first = segment[cursor];

  if (first === "1" || first === "2") {
    cursor += 1;
  } else if (first === "&") {
    if (segment[cursor + 1] !== ">") return null;
    cursor += 2;

    while (cursor < segment.length && isWhitespaceChar(segment[cursor])) {
      cursor += 1;
    }

    if (
      segment.startsWith("/dev/null", cursor) &&
      !isWordChar(segment[cursor + 9])
    ) {
      return cursor + 9;
    }

    return null;
  }

  if (segment[cursor] !== ">") return null;
  cursor += 1;

  if (segment[cursor] === "&") {
    const fd = segment[cursor + 1];

    if ((fd === "1" || fd === "2") && !isWordChar(segment[cursor + 2])) {
      return cursor + 2;
    }

    return null;
  }

  while (cursor < segment.length && isWhitespaceChar(segment[cursor])) {
    cursor += 1;
  }

  if (
    segment.startsWith("/dev/null", cursor) &&
    !isWordChar(segment[cursor + 9])
  ) {
    return cursor + 9;
  }

  return null;
}

function stripHarmlessTrailingRedirects(segment: string): string {
  let result = "";
  let i = 0;

  while (i < segment.length) {
    let probe = i;

    while (probe < segment.length && isWhitespaceChar(segment[probe])) {
      probe += 1;
    }

    const matchEnd = matchHarmlessRedirectEnd(segment, probe);

    if (matchEnd !== null) {
      i = matchEnd;
      continue;
    }

    if (probe > i) {
      result += segment.slice(i, probe);
      i = probe;
      continue;
    }

    result += segment[i]!;
    i += 1;
  }

  return result.trim();
}

function tokenizeSimple(segment: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let inToken = false;

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;

    if (quote !== null) {
      inToken = true;

      if (ch === "\\" && quote === '"' && i + 1 < segment.length) {
        current += segment[i + 1]!;
        i += 1;
        continue;
      }

      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }

      continue;
    }

    if (ch === "\\") {
      inToken = true;

      if (i + 1 < segment.length) {
        current += segment[i + 1]!;
        i += 1;
      }

      continue;
    }

    if (ch === "'" || ch === '"') {
      inToken = true;
      quote = ch;
      continue;
    }

    if (/\s/u.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = "";
        inToken = false;
      }

      continue;
    }

    inToken = true;
    current += ch;
  }

  if (inToken) {
    tokens.push(current);
  }

  return tokens;
}

function isWriteCommand(tokens: readonly string[]): boolean {
  if (tokens.length === 0) return false;
  const exec = executableBasename(tokens[0]!);

  if (exec === "tee") return true;

  if (
    exec === "sed" &&
    tokens.slice(1).some((token) => /^-(?:\S*i|--in-place)/u.test(token))
  ) {
    return true;
  }

  return false;
}

function classifyBenignProbeSegment(
  segment: string,
): "search" | "probe" | "harmless" | "investigate" | "other" {
  const cleaned = stripHarmlessTrailingRedirects(
    segment.trim().replace(SHELL_LOOP_KEYWORD_PREFIX, ""),
  );

  if (cleaned.length === 0) return "harmless";

  const firstRaw = tokenizeSimple(cleaned)[0];

  if (firstRaw === undefined) return "harmless";

  if (SHELL_CONTROL_WORDS.has(firstRaw.toLowerCase())) {
    return "harmless";
  }

  const withoutEnv = cleaned
    .replace(SHELL_ENV_OR_WRAPPER_NO_COMMAND_PATTERN, "")
    .trim();

  if (withoutEnv.length === 0) return "harmless";

  const rawTokens = tokenizeSimple(withoutEnv);

  if (rawTokens.length === 0) return "harmless";

  const rawExec = executableBasename(rawTokens[0]!);

  if (rawExec === "command") {
    const flag = rawTokens[1];

    if (flag === "-v" || flag === "-V") {
      return "probe";
    }

    const inner = withoutEnv.replace(/^command\s+/u, "").trim();

    return classifyBenignProbeSegment(inner);
  }

  if (isWriteCommand(rawTokens)) {
    return "other";
  }

  if (SEARCH_NO_MATCH_EXECUTABLES.has(rawExec)) {
    return "search";
  }

  if (rawExec === "git") {
    const sub = rawTokens[1]?.toLowerCase();

    if (sub === "grep") return "search";

    if (
      sub === "diff" &&
      rawTokens.some((token) => token === "--quiet" || token === "--exit-code")
    ) {
      return "probe";
    }

    if (sub === "check-ignore") return "probe";

    if (sub === "merge-base" && rawTokens.includes("--is-ancestor")) {
      return "probe";
    }

    if (
      sub === "rev-parse" &&
      (rawTokens.includes("--verify") ||
        rawTokens.includes("--is-inside-work-tree"))
    ) {
      return "probe";
    }
  }

  if (SIMPLE_BENIGN_PROBE_EXECUTABLES.has(rawExec)) {
    return "probe";
  }

  if (
    rawTokens[1]?.toLowerCase() === "auth" &&
    rawTokens[2]?.toLowerCase() === "status"
  ) {
    return "probe";
  }

  if (
    rawExec === "agy" &&
    rawTokens[1]?.toLowerCase() === "login" &&
    rawTokens.includes("--status")
  ) {
    return "probe";
  }

  if (HARMLESS_SEGMENT_EXECUTABLES.has(rawExec)) {
    return "harmless";
  }

  if (rawExec === "sed" && rawTokens.includes("-n")) {
    return "harmless";
  }

  if (classifyShellCommandPhase(withoutEnv) === "investigate") {
    return "investigate";
  }

  return "other";
}

function isBenignExitOneCommand(
  command: string | undefined,
  exitCode: number | null | undefined,
  output?: string | null,
): "search" | "probe" | null {
  if (exitCode !== 1 || !command) return null;
  const trimmed = command.trim();

  if (trimmed.length === 0) return null;

  if (
    output &&
    (EXECUTION_FAILURE_OUTPUT_PATTERN.test(output) ||
      NON_ONE_EXIT_OUTPUT_PATTERN.test(output))
  ) {
    return null;
  }

  const unwrapped = extractShellCommandFromString(trimmed) ?? trimmed;
  const phase = classifyShellCommandPhase(unwrapped);

  if (phase === "build" || phase === "test" || phase === "ship") {
    return null;
  }

  const segments = splitShellSegmentsQuoteAware(unwrapped);
  let sawSearch = false;
  let sawProbe = false;

  for (const segment of segments) {
    if (segmentHasDisallowedWriteRedirect(segment)) {
      return null;
    }

    const kind = classifyBenignProbeSegment(segment);

    if (kind === "other") {
      return null;
    }

    if (kind === "search") sawSearch = true;

    if (kind === "probe") sawProbe = true;
  }

  if (sawSearch && !sawProbe) return "search";

  if (sawProbe || sawSearch) return "probe";

  return null;
}

export function classifyShellCommandPhase(
  command: string,
): CommandPhase | null {
  const shellCommand = extractShellCommandFromString(command) ?? command;
  let result: CommandPhase | null = null;

  for (const segment of shellCommand.split(/&&|\|\||;|\||\n/u)) {
    const unwrapped = segment.trim().replace(WRAPPER_PREFIX_PATTERN, "");

    if (TRIVIAL_SETUP_PATTERN.test(unwrapped)) continue;

    const phase = COMMAND_PATTERNS.find(([, patterns]) =>
      patterns.some((pattern) => pattern.test(unwrapped)),
    )?.[0];

    if (
      phase !== undefined &&
      (result === null || COMMAND_RANK[phase] > COMMAND_RANK[result])
    )
      result = phase;
  }

  return result;
}

export function extractPrimaryShellExecutable(command: string): string | null {
  const shellCommand = extractShellCommandFromString(command) ?? command;

  for (const segment of splitShellSegmentsQuoteAware(shellCommand)) {
    const cleaned = segment.trim().replace(SHELL_LOOP_KEYWORD_PREFIX, "");

    if (cleaned.length === 0) continue;

    const unwrapped = cleaned.replace(WRAPPER_PREFIX_PATTERN, "").trim();

    if (unwrapped.length === 0 || TRIVIAL_SETUP_PATTERN.test(unwrapped)) {
      continue;
    }

    const first = tokenizeSimple(unwrapped)[0];

    if (!first || SHELL_CONTROL_WORDS.has(first.toLowerCase())) continue;

    return executableBasename(first);
  }

  return null;
}

export function isBenignNonZeroCommandExit(
  command: string | undefined,
  exitCode: number | null | undefined,
  output?: string | null,
): boolean {
  return isBenignExitOneCommand(command, exitCode, output) !== null;
}

export function isSearchNoMatchCommand(
  command: string | undefined,
  exitCode: number | null | undefined,
  output?: string | null,
): boolean {
  return isBenignExitOneCommand(command, exitCode, output) === "search";
}
