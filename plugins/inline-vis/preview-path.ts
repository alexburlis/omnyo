import path from "node:path";

export type PreviewKind = "html" | "markdown";

const PREVIEW_KIND_BY_EXTENSION: ReadonlyMap<string, PreviewKind> = new Map([
  [".html", "html"],
  [".htm", "html"],
  [".md", "markdown"],
  [".markdown", "markdown"],
]);

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`"${field}" must be a non-empty string`);
  }

  return value.trim();
}

export function previewKind(file: string): PreviewKind {
  const extension = path.posix.extname(file).toLowerCase();
  const kind = PREVIEW_KIND_BY_EXTENSION.get(extension);

  if (kind === undefined) {
    throw new Error(
      `"file" must end with .html, .htm, .md, or .markdown, got ${JSON.stringify(file)}`,
    );
  }

  return kind;
}

export function requireRelativePreviewFile(value: unknown): string {
  const file = requireNonEmptyString(value, "file");

  if (path.posix.isAbsolute(file) || path.win32.isAbsolute(file)) {
    throw new Error(`"file" must be source-relative, not absolute: ${file}`);
  }

  if (/^[a-zA-Z]:/.test(file)) {
    throw new Error(`"file" must be source-relative, not absolute: ${file}`);
  }

  const slashNormalized = file.replace(/\\/g, "/");

  if (slashNormalized.split("/").includes("..")) {
    throw new Error(`"file" must not contain traversal segments: ${file}`);
  }

  const normalized = path.posix.normalize(slashNormalized);

  if (
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.includes("/../") ||
    normalized === "." ||
    normalized.startsWith("/")
  ) {
    throw new Error(`"file" must not escape its source: ${file}`);
  }

  previewKind(normalized);

  return normalized;
}
