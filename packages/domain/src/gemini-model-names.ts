const ORCHESTRATOR_PREFIX = "gemini-pro-orchestrator-";

const AUTO_GEMINI_PREFIX = "auto-gemini-";

const GEMINI_PREFIX = "gemini-";

const TRAILING_QUALIFIERS = new Set(["preview", "exp", "latest"]);

const DATED_QUALIFIERS = new Set(["preview", "exp"]);

function formatSlugToken(token: string): string {
  if (/^\d+(?:\.\d+)*$/u.test(token)) {
    return token;
  }

  if (/^[a-z]+$/iu.test(token)) {
    return token.charAt(0).toUpperCase() + token.slice(1).toLowerCase();
  }

  return token;
}

function formatGeminiRest(tokens: readonly string[]): string | null {
  if (tokens.length === 0 || tokens.some((token) => token.length === 0)) {
    return null;
  }

  const lastToken = tokens.at(-1)!;
  const lowerLast = lastToken.toLowerCase();

  if (tokens.length >= 2 && TRAILING_QUALIFIERS.has(lowerLast)) {
    const base = tokens.slice(0, -1).map(formatSlugToken).join(" ");

    return `Gemini ${base} (${formatSlugToken(lastToken)})`;
  }

  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index]!;

    if (!DATED_QUALIFIERS.has(token.toLowerCase())) {
      continue;
    }

    const tail = tokens.slice(index + 1);

    if (
      tail.length >= 1 &&
      tail.length <= 3 &&
      tail.every((part) => /^\d+$/u.test(part))
    ) {
      const base = tokens.slice(0, index).map(formatSlugToken).join(" ");

      return `Gemini ${base} (${formatSlugToken(token)} ${tail.join("-")})`;
    }
  }

  return `Gemini ${tokens.map(formatSlugToken).join(" ")}`;
}

export function formatGeminiModelSlug(slug: string): string | null {
  const trimmed = slug.trim();

  if (trimmed === "" || /\s/u.test(trimmed) || trimmed.includes("/")) {
    return null;
  }

  const lower = trimmed.toLowerCase();

  if (
    lower === "antigravity-orchestrator" ||
    lower === "gemini-pro-orchestrator"
  ) {
    return "Orchestrator";
  }

  if (lower.startsWith(ORCHESTRATOR_PREFIX)) {
    const variantTokens = trimmed.slice(ORCHESTRATOR_PREFIX.length).split("-");

    if (
      variantTokens.length === 0 ||
      variantTokens.some((token) => token.length === 0)
    ) {
      return null;
    }

    return `Orchestrator (${variantTokens.map(formatSlugToken).join(" ")})`;
  }

  if (lower.startsWith(AUTO_GEMINI_PREFIX)) {
    const restTokens = trimmed.slice(AUTO_GEMINI_PREFIX.length).split("-");

    if (
      restTokens.length === 0 ||
      restTokens.some((token) => token.length === 0)
    ) {
      return null;
    }

    return `Auto (Gemini ${restTokens.map(formatSlugToken).join(" ")})`;
  }

  if (lower.startsWith(GEMINI_PREFIX)) {
    return formatGeminiRest(trimmed.slice(GEMINI_PREFIX.length).split("-"));
  }

  return null;
}

export function formatAcpModelDisplayName(
  modelId: string,
  rawName: string | undefined,
): string {
  const trimmed = rawName?.trim() ?? "";

  if (trimmed === "" || trimmed.toLowerCase() === modelId.toLowerCase()) {
    return formatGeminiModelSlug(modelId) ?? modelId;
  }

  return formatGeminiModelSlug(trimmed) ?? trimmed;
}
