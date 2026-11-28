import { SaxesParser, type SaxesTagNS } from "saxes";
import { PLUGIN_ICON_MAX_BYTES } from "@omnyo/domain";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace";

const DOCTYPE_OR_ENTITY_PATTERN = /<!\s*(?:DOCTYPE|ENTITY)\b/iu;

const FORBIDDEN_ACTIVE_ELEMENTS: ReadonlySet<string> = new Set([
  "script",
  "handler",
  "listener",
  "foreignobject",
  "iframe",
]);

const FORBIDDEN_ICON_ELEMENTS: ReadonlySet<string> = new Set([
  ...FORBIDDEN_ACTIVE_ELEMENTS,
  "image",
  "video",
  "audio",
  "a",
  "style",
]);

const SAFE_RASTER_DATA_URI_PATTERN =
  /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=\s]+$/iu;

function normalizeUrlScheme(value: string): string {
  return value
    .replace(/[\t\n\r]/gu, "")
    .replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/gu, "")
    .toLowerCase();
}

function dangerousUrlScheme(value: string): string | null {
  const normalized = normalizeUrlScheme(value);

  if (normalized.startsWith("javascript:")) return "javascript:";

  if (normalized.startsWith("vbscript:")) return "vbscript:";

  if (/^data:\s*text\/html\b/u.test(normalized)) return "data:text/html";

  return null;
}

function isExternalUrl(value: string): boolean {
  const normalized = normalizeUrlScheme(value);

  return (
    normalized.startsWith("http:") ||
    normalized.startsWith("https:") ||
    normalized.startsWith("//")
  );
}

function hasExternalUrlFunction(value: string): boolean {
  for (const match of value.matchAll(
    /(?:url|src|image-set|image)\(\s*["']?\s*/giu,
  )) {
    if (value[match.index + match[0].length] !== "#") {
      return true;
    }
  }

  return false;
}

function isForbiddenAnimatedAttribute(value: string): boolean {
  const target = value.trim().toLowerCase();

  return (
    target.startsWith("on") || target === "href" || target.endsWith(":href")
  );
}

function activeVectorProblem(
  tag: SaxesTagNS,
  options: { allowRasterDataHref: boolean },
): string | null {
  const localLower = tag.local.toLowerCase();

  if (FORBIDDEN_ACTIVE_ELEMENTS.has(localLower)) {
    return `must not contain a <${tag.name}> element`;
  }

  for (const attribute of Object.values(tag.attributes)) {
    const name = attribute.local.toLowerCase();

    if (name.startsWith("on")) {
      return `must not contain a <${tag.name} ${attribute.name}> event handler attribute`;
    }

    const dangerousScheme = dangerousUrlScheme(attribute.value);

    if (dangerousScheme !== null) {
      return `must not contain a ${dangerousScheme} URL in <${tag.name} ${attribute.name}>`;
    }

    if (name === "href") {
      const normalized = normalizeUrlScheme(attribute.value);

      if (normalized.startsWith("#")) {
        continue;
      }

      if (
        options.allowRasterDataHref &&
        SAFE_RASTER_DATA_URI_PATTERN.test(normalized)
      ) {
        continue;
      }

      if (isExternalUrl(attribute.value) || !options.allowRasterDataHref) {
        return `must not reference ${JSON.stringify(attribute.value)} through <${tag.name} ${attribute.name}>; only same-document "#" references are allowed`;
      }

      return `must not reference ${JSON.stringify(attribute.value)} through <${tag.name} ${attribute.name}>`;
    }

    if (attribute.value.includes("\\")) {
      return `must not contain a CSS escape in <${tag.name} ${attribute.name}>`;
    }

    if (hasExternalUrlFunction(attribute.value)) {
      return `must not reference ${JSON.stringify(attribute.value)} through <${tag.name} ${attribute.name}>; only same-document "url(#…)" references are allowed`;
    }

    if (
      name === "attributename" &&
      isForbiddenAnimatedAttribute(attribute.value)
    ) {
      return `must not animate ${JSON.stringify(attribute.value)} through <${tag.name} ${attribute.name}>`;
    }

    if (name === "base" && attribute.uri === XML_NAMESPACE) {
      return `must not contain a <${tag.name} ${attribute.name}> attribute`;
    }
  }

  return null;
}

function declaredIconProblem(tag: SaxesTagNS): string | null {
  if (tag.uri !== "" && tag.uri !== SVG_NAMESPACE) {
    return `contains a <${tag.name}> element outside the SVG namespace`;
  }

  if (FORBIDDEN_ICON_ELEMENTS.has(tag.local.toLowerCase())) {
    return `must not contain a <${tag.local}> element`;
  }

  return activeVectorProblem(tag, { allowRasterDataHref: false });
}

interface SvgRules {
  structure: boolean;
  elementProblem: (tag: SaxesTagNS) => string | null;
}

const COMPACT_ICON_RULES: SvgRules = {
  structure: true,
  elementProblem: declaredIconProblem,
};

const LOGO_RULES: SvgRules = {
  structure: false,
  elementProblem: (tag) =>
    activeVectorProblem(tag, { allowRasterDataHref: true }),
};

const DECLARED_ICON_RULES: SvgRules = {
  structure: true,
  elementProblem: declaredIconProblem,
};

function assertValidPluginSvg(
  bytes: Uint8Array,
  subject: string,
  rules: SvgRules,
): void {
  let source: string;

  if (rules.structure) {
    try {
      source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new Error(`${subject} must contain valid UTF-8 SVG bytes`);
    }
  } else {
    source = new TextDecoder("utf-8").decode(bytes);
  }

  const roots: Array<{ local: string; uri: string }> = [];
  let parseError: string | null = null;
  let hasDoctype = false;
  let hasProcessingInstruction = false;
  let problem: string | null = null;
  const parser = new SaxesParser({ xmlns: true });
  parser.on("opentag", (tag) => {
    if (roots.length === 0) roots.push({ local: tag.local, uri: tag.uri });
    problem ??= rules.elementProblem(tag);
  });
  parser.on("doctype", () => {
    hasDoctype = true;
  });
  parser.on("processinginstruction", () => {
    hasProcessingInstruction = true;
  });
  parser.on("error", (error) => {
    parseError ??= error.message;
  });
  parser.write(source).close();

  if (hasDoctype || DOCTYPE_OR_ENTITY_PATTERN.test(source)) {
    throw new Error(`${subject} must not contain a doctype declaration`);
  }

  if (rules.structure) {
    if (hasProcessingInstruction) {
      throw new Error(`${subject} must not contain processing instructions`);
    }

    if (parseError !== null) {
      throw new Error(`${subject} is not valid SVG XML: ${parseError}`);
    }

    const root = roots[0];

    if (
      root === undefined ||
      root.local !== "svg" ||
      (root.uri !== "" && root.uri !== SVG_NAMESPACE)
    ) {
      throw new Error(`${subject} must have an <svg> root element`);
    }
  }

  if (problem !== null) {
    throw new Error(`${subject} ${problem}`);
  }
}

export function assertValidPluginCompactIconSvg(
  bytes: Uint8Array,
  label = "omnyo.branding.icon",
): void {
  assertValidPluginSvg(bytes, `manifest ${label}`, COMPACT_ICON_RULES);
}

export function assertValidPluginLogoSvg(
  bytes: Uint8Array,
  subject: string,
): void {
  assertValidPluginSvg(bytes, subject, LOGO_RULES);
}

export function assertValidPluginIconSvg(
  bytes: Uint8Array,
  label: string,
): void {
  if (bytes.byteLength > PLUGIN_ICON_MAX_BYTES) {
    throw new Error(
      `manifest ${label} is ${bytes.byteLength} bytes; the limit is ${PLUGIN_ICON_MAX_BYTES}`,
    );
  }

  assertValidPluginSvg(bytes, `manifest ${label}`, DECLARED_ICON_RULES);
}
