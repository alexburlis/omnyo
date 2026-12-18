import type { ThreadEvent } from "./provider-event.js";

export const CREDENTIAL_REDACTION_MARKER = "[REDACTED]";

const INVALID_JSON_REDACTION_MARKER =
  "[Content withheld: this text could not be safely displayed]";

export interface CredentialRedactionOptions {
  invalidJsonText?: "throw" | "withhold";
}

const MAX_STRING_CHARS = 16 * 1024 * 1024;

const MAX_NODES = 100_000;

const MAX_DEPTH = 64;

const MAX_KNOWN_VALUES = 1024;

const MAX_KNOWN_VALUE_CHARS = 1024 * 1024;

export class CredentialRedactionError extends Error {
  constructor() {
    super("Credential redaction failed; content withheld");
    this.name = "CredentialRedactionError";
  }
}

const CREDENTIAL_FIELD_CACHE_LIMIT = 4096;

const credentialFieldNames = new Map<string, boolean>();

const PRIVATE_KEY_PATTERN =
  /-----BEGIN (?:[A-Z ]* )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z ]* )?PRIVATE KEY-----|$)/g;

const PROVIDER_TOKEN_PATTERN =
  /\boseo_[A-Za-z0-9._-]{11,}|\bghs_[0-9]+_[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){2}(?![A-Za-z0-9_-])|\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|(?:bb|omnyo)(?:de|cm|cred|dh)_[A-Za-z0-9_-]{8,}|AKIA[A-Z0-9]{16})\b/g;

const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g;

const BEARER_PATTERN = /\bBearer[ \t]+[^\s"',;<>]+/gi;

const POSSIBLE_SECRET_PATTERN =
  /-----BEGIN |oseo_|sk-|gh[pousr]_|github_pat_|xox[baprs]-|(?:bb|omnyo)(?:de|cm|cred|dh)_|AKIA|eyJ|bearer/i;

const POSSIBLE_CREDENTIAL_LABEL_PATTERN =
  /pass(?:word|wd)|secret|token|key|authorization|credential|cookie/i;

const JSON_TEXT_PATTERN =
  /^\s*(?:\{\s*(?:"|\}|$)|\[\s*(?:"|\{|\[|\]|-?\d|true\b|false\b|null\b|$))/;

function findLeadingJsonValueEnd(text: string, start: number): number {
  const first = text[start];

  if (first !== "{" && first !== "[") return -1;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = start; index < text.length; index += 1) {
    const ch = text[index];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }

      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === "{" || ch === "[") {
      depth += 1;

      if (depth > MAX_DEPTH) return -1;
    } else if (ch === "}" || ch === "]") {
      depth -= 1;

      if (depth === 0) return index;
    }
  }

  return -1;
}

function mightContainStructuredSecret(
  text: string,
  hasKnownValues: boolean,
): boolean {
  return (
    POSSIBLE_CREDENTIAL_LABEL_PATTERN.test(text) ||
    /\\u[0-9a-f]{4}/i.test(text) ||
    (hasKnownValues && text.includes("\\"))
  );
}

const CREDENTIAL_LABEL_PATTERN =
  /(?<![\w.-])(["']?([\w.-]+)["']?[ \t]*[:=][ \t]*)/g;

const QUOTED_OR_TOKEN_VALUE_PATTERN =
  /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s"',;{}]+/y;

const AUTHORIZATION_SCHEME_PATTERN = /[A-Za-z][A-Za-z0-9._-]*[ \t]+/y;

const AUTHORIZATION_PARAMETER_PATTERN = /[A-Za-z0-9._-]+=/y;

const AUTHORIZATION_PARAMETER_VALUE_PATTERN =
  /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s"',{}<>]+/y;

const AUTHORIZATION_TOKEN_PATTERN = /[^\s"',;{}<>]+/y;

const HEADER_SEPARATOR_PATTERN = /[ \t]*([,;])[ \t]*/y;

const COOKIE_PAIR_PATTERN = /[^\s"',;{}=]+=/y;

const COOKIE_PAIR_VALUE_PATTERN = /"[^"\r\n]*"|[^\s"',;{}]*/y;

const COOKIE_EXPIRES_PATTERN = /Expires=[^;\r\n"'{}\]]+/iy;

const COOKIE_FLAG_PATTERN = /(?:HttpOnly|Secure|Partitioned)\b/iy;

const knownValuePatterns = new WeakMap<readonly string[], RegExp | undefined>();

function normalizeFieldName(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toUpperCase();
}

function isTokenCounterField(normalized: string): boolean {
  return (
    normalized.endsWith("_TOKENS") ||
    /^(?:TOKEN_USAGE|TOKENS_USAGE|TOKEN_COUNTS?|TOKENS_USED|TOKEN_LIMITS?|TOKEN_BUDGETS?|TOKEN_WINDOW)$/.test(
      normalized,
    )
  );
}

function isNumericCounterField(name: string): boolean {
  const normalized = normalizeFieldName(name);

  if (normalized === "TOKENS" || isTokenCounterField(normalized)) return true;

  return /(?:^|_)(?:USAGE|COUNTS?|TOTALS?|LIMITS?|BUDGETS?|SIZES?|LENGTHS?|WINDOW|MS|SECONDS|BYTES|CHARS)(?:_|$)/.test(
    normalized,
  );
}

export function isCredentialField(name: string): boolean {
  const cached = credentialFieldNames.get(name);

  if (cached !== undefined) return cached;

  const result = classifyCredentialField(name);

  if (credentialFieldNames.size >= CREDENTIAL_FIELD_CACHE_LIMIT)
    credentialFieldNames.clear();
  credentialFieldNames.set(name, result);

  return result;
}

function classifyCredentialField(name: string): boolean {
  const normalized = normalizeFieldName(name);

  if (/^(?:NEXT_PUBLIC_|PUBLIC_|VITE_)/.test(normalized)) return false;

  if (isTokenCounterField(normalized)) return false;

  return /(?:^|_)(?:PASSWORDS?|PASSWDS?|SECRETS?|TOKENS?|API_KEYS?|AUTHORIZATION|ACCESS_KEYS?|PRIVATE_KEYS?|CREDENTIALS?|COOKIES?)(?:_|$)/.test(
    normalized,
  );
}

function matchAt(pattern: RegExp, text: string, start: number): string | undefined {
  pattern.lastIndex = start;

  return pattern.exec(text)?.[0];
}

function matchAuthorizationParameter(text: string, start: number): number {
  const name = matchAt(AUTHORIZATION_PARAMETER_PATTERN, text, start);

  if (name === undefined) return start;

  const value = matchAt(AUTHORIZATION_PARAMETER_VALUE_PATTERN, text, start + name.length);

  return value === undefined ? start : start + name.length + value.length;
}

function matchAuthorizationValue(text: string, start: number): string | undefined {
  const scheme = matchAt(AUTHORIZATION_SCHEME_PATTERN, text, start);

  if (scheme === undefined) return matchAt(QUOTED_OR_TOKEN_VALUE_PATTERN, text, start);

  const valueStart = start + scheme.length;
  let end = matchAuthorizationParameter(text, valueStart);

  if (end === valueStart) {
    const value = matchAt(AUTHORIZATION_TOKEN_PATTERN, text, valueStart);

    return value === undefined ? scheme.trimEnd() : text.slice(start, valueStart + value.length);
  }

  while (true) {
    const separator = matchAt(HEADER_SEPARATOR_PATTERN, text, end);

    if (separator === undefined || !separator.includes(",")) break;

    const parameterStart = end + separator.length;
    const parameterEnd = matchAuthorizationParameter(text, parameterStart);

    if (parameterEnd === parameterStart) break;
    end = parameterEnd;
  }

  return text.slice(start, end);
}

function matchCookiePair(text: string, start: number): number {
  const name = matchAt(COOKIE_PAIR_PATTERN, text, start);

  if (name === undefined) return start;

  const value = matchAt(COOKIE_PAIR_VALUE_PATTERN, text, start + name.length);

  return start + name.length + (value?.length ?? 0);
}

function matchCookieValue(text: string, start: number): string | undefined {
  const initial = matchAt(QUOTED_OR_TOKEN_VALUE_PATTERN, text, start);

  if (initial === undefined || initial.startsWith('"') || initial.startsWith("'")) return initial;

  let end = matchCookiePair(text, start);

  if (end === start) end = start + initial.length;

  while (true) {
    const separator = matchAt(HEADER_SEPARATOR_PATTERN, text, end);

    if (separator === undefined) break;

    const fieldStart = end + separator.length;
    const acceptsAttribute = separator.includes(";");

    const expires = acceptsAttribute
      ? matchAt(COOKIE_EXPIRES_PATTERN, text, fieldStart)
      : undefined;

    if (expires !== undefined) {
      end = fieldStart + expires.length;
      continue;
    }

    const pairEnd = matchCookiePair(text, fieldStart);

    if (pairEnd !== fieldStart) {
      end = pairEnd;
      continue;
    }

    const flag = acceptsAttribute ? matchAt(COOKIE_FLAG_PATTERN, text, fieldStart) : undefined;

    if (flag === undefined) break;
    end = fieldStart + flag.length;
  }

  return text.slice(start, end);
}

function matchCredentialLabelValue(
  text: string,
  start: number,
  name: string,
): string | undefined {
  const normalized = normalizeFieldName(name);

  if (/(?:^|_)AUTHORIZATION$/.test(normalized)) return matchAuthorizationValue(text, start);

  if (/(?:^|_)COOKIES?$/.test(normalized)) return matchCookieValue(text, start);

  return matchAt(QUOTED_OR_TOKEN_VALUE_PATTERN, text, start);
}

function redactCredentialLabels(text: string): string {
  if (!text.includes(":") && !text.includes("=")) return text;

  if (!POSSIBLE_CREDENTIAL_LABEL_PATTERN.test(text)) return text;

  const parts: string[] = [];
  let cursor = 0;

  for (const match of text.matchAll(CREDENTIAL_LABEL_PATTERN)) {
    const name = match[2]?.replace(/^[^A-Za-z]+/, "");
    const start = match.index + match[0].length;

    if (name === undefined || !isCredentialField(name) || start < cursor)
      continue;

    const value = matchCredentialLabelValue(text, start, name);

    if (value === undefined) continue;

    const quote =
      value.length >= 2 && value.startsWith('"') && value.endsWith('"')
        ? '"'
        : value.length >= 2 && value.startsWith("'") && value.endsWith("'")
          ? "'"
          : "";

    parts.push(
      text.slice(cursor, start),
      `${quote}${CREDENTIAL_REDACTION_MARKER}${quote}`,
    );
    cursor = start + value.length;
  }

  parts.push(text.slice(cursor));

  return parts.join("");
}

function compileKnownValuePattern(
  knownValues: readonly string[],
): RegExp | undefined {
  const reusable = Object.isFrozen(knownValues);

  if (reusable && knownValuePatterns.has(knownValues))
    return knownValuePatterns.get(knownValues);

  const values = [...new Set(knownValues.filter((value) => value.length > 0))];

  if (
    values.length > MAX_KNOWN_VALUES ||
    values.reduce((total, value) => total + value.length, 0) >
      MAX_KNOWN_VALUE_CHARS
  )
    throw new CredentialRedactionError();

  const pattern =
    values.length === 0
      ? undefined
      : new RegExp(
          values
            .sort((left, right) => right.length - left.length)
            .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
            .join("|"),
          "g",
        );

  if (reusable) knownValuePatterns.set(knownValues, pattern);

  return pattern;
}

function createCredentialRedactor(
  knownValues: readonly string[],
  options: CredentialRedactionOptions = {},
) {
  const exactPattern = compileKnownValuePattern(knownValues);
  let stringChars = 0;

  const redactPlainTextCore = (text: string): string => {
    let result =
      exactPattern === undefined
        ? text
        : text.replace(exactPattern, CREDENTIAL_REDACTION_MARKER);

    if (POSSIBLE_SECRET_PATTERN.test(result))
      result = result
        .replace(PRIVATE_KEY_PATTERN, CREDENTIAL_REDACTION_MARKER)
        .replace(PROVIDER_TOKEN_PATTERN, CREDENTIAL_REDACTION_MARKER)
        .replace(JWT_PATTERN, CREDENTIAL_REDACTION_MARKER)
        .replace(BEARER_PATTERN, `Bearer ${CREDENTIAL_REDACTION_MARKER}`);

    return redactCredentialLabels(result);
  };

  const redactPlainText = (text: string): string => {
    stringChars += text.length;

    if (stringChars > MAX_STRING_CHARS) throw new CredentialRedactionError();

    return redactPlainTextCore(text);
  };

  const matchesKnownValue = (value: string): boolean => {
    if (exactPattern === undefined) return false;
    exactPattern.lastIndex = 0;

    return exactPattern.test(value);
  };

  let nodes = 0;

  const defineOwnProperty = (
    target: Record<string, unknown>,
    key: string,
    value: unknown,
  ): void => {
    Object.defineProperty(target, key, {
      configurable: true,
      enumerable: true,
      value,
      writable: true,
    });
  };

  const visit = (
    current: object,
    depth: number,
    credentialContext: boolean,
  ): object => {
    if (depth > MAX_DEPTH) throw new CredentialRedactionError();

    if (Array.isArray(current)) {
      let copy: unknown[] | null = null;

      for (let index = 0; index < current.length; index += 1) {
        nodes += 1;

        if (nodes > MAX_NODES) throw new CredentialRedactionError();

        const child: unknown = current[index];
        let next: unknown = child;

        if (typeof child === "string") {
          const sanitized = redactText(child, depth + 1);
          next = credentialContext ? CREDENTIAL_REDACTION_MARKER : sanitized;
        } else if (typeof child === "number" || typeof child === "boolean") {
          if (credentialContext || matchesKnownValue(String(child)))
            next = CREDENTIAL_REDACTION_MARKER;
        } else if (child !== null && typeof child === "object") {
          next = visit(child, depth + 1, credentialContext);
        }

        if (next === child) continue;
        copy ??= [...current];
        copy[index] = next;
      }

      return copy ?? current;
    }

    const entries = Object.entries(current);
    let copy: Record<string, unknown> | null = null;

    for (let index = 0; index < entries.length; index += 1) {
      nodes += 1;

      if (nodes > MAX_NODES) throw new CredentialRedactionError();

      const entry = entries[index];

      if (entry === undefined) continue;

      const [key, child] = entry;
      const redactedKey = redactPlainText(key);
      const sensitive = credentialContext || isCredentialField(key);
      let next: unknown = child;

      if (typeof child === "string") {
        const sanitized = redactText(child, depth + 1);
        next = sensitive ? CREDENTIAL_REDACTION_MARKER : sanitized;
      } else if (typeof child === "number") {
        if (
          matchesKnownValue(String(child)) ||
          (sensitive && !isNumericCounterField(key))
        )
          next = CREDENTIAL_REDACTION_MARKER;
      } else if (typeof child === "boolean") {
        if (sensitive || matchesKnownValue(String(child)))
          next = CREDENTIAL_REDACTION_MARKER;
      } else if (child !== null && typeof child === "object") {
        next = visit(child, depth + 1, sensitive);
      }

      if (copy === null) {
        if (redactedKey === key && next === child) continue;
        copy = {};

        for (let previous = 0; previous < index; previous += 1) {
          const prior = entries[previous];

          if (prior !== undefined) defineOwnProperty(copy, prior[0], prior[1]);
        }
      }

      defineOwnProperty(copy, redactedKey, next);
    }

    return copy ?? current;
  };

  const withholdOrThrowInvalidJson = (): string => {
    if (options.invalidJsonText === "withhold")
      return INVALID_JSON_REDACTION_MARKER;
    throw new CredentialRedactionError();
  };

  const redactText = (text: string, depth: number): string => {
    const plain = redactPlainText(text);

    if (!JSON_TEXT_PATTERN.test(text)) return plain;
    let decoded: unknown;

    try {
      decoded = JSON.parse(text);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw new CredentialRedactionError();

      let cursor = 0;
      const parts: string[] = [];

      while (cursor < text.length) {
        let wsEnd = cursor;

        while (wsEnd < text.length && /\s/.test(text[wsEnd]!)) wsEnd += 1;

        if (wsEnd >= text.length) {
          parts.push(text.slice(cursor));
          break;
        }

        const remaining = text.slice(wsEnd);

        if (JSON_TEXT_PATTERN.test(remaining)) {
          const end = findLeadingJsonValueEnd(text, wsEnd);

          if (end !== -1) {
            const segment = text.slice(wsEnd, end + 1);
            let segDecoded: unknown;
            let parsed = false;

            try {
              segDecoded = JSON.parse(segment);
              parsed = true;
            } catch {
              parsed = false;
            }

            if (
              parsed &&
              segDecoded !== null &&
              typeof segDecoded === "object"
            ) {
              if (wsEnd > cursor) parts.push(text.slice(cursor, wsEnd));
              const segRedacted = visit(segDecoded, depth, false);
              parts.push(
                segRedacted !== segDecoded
                  ? JSON.stringify(segRedacted)
                  : redactPlainTextCore(segment),
              );
              cursor = end + 1;
              continue;
            }
          }

          if (mightContainStructuredSecret(remaining, exactPattern !== undefined))
            return withholdOrThrowInvalidJson();

          parts.push(redactPlainTextCore(text.slice(cursor)));
          break;
        }

        parts.push(redactPlainTextCore(text.slice(cursor)));
        break;
      }

      return parts.join("");
    }

    if (decoded === null || typeof decoded !== "object")
      throw new CredentialRedactionError();

    const redacted = visit(decoded, depth, false);

    if (redacted !== decoded) return JSON.stringify(redacted);

    return plain !== text ? plain : text;
  };

  return {
    redactText: (text: string) => redactText(text, 0),
    redactPayload<T extends object>(value: T): T {
      return visit(value, 0, false) as T;
    },
  };
}

export function createCredentialTextRedactor(
  knownValues: readonly string[],
): (text: string) => string {
  return createCredentialRedactor(knownValues).redactText;
}

export function redactCredentialText(
  text: string,
  knownValues: readonly string[] = [],
): string {
  return createCredentialTextRedactor(knownValues)(text);
}

export function redactCredentialPayload<T extends object>(
  value: T,
  knownValues: readonly string[] = [],
  options: CredentialRedactionOptions = {},
): T {
  return createCredentialRedactor(knownValues, options).redactPayload(value);
}

export function maskProviderEnvironmentEvent(event: ThreadEvent): ThreadEvent {
  if (event.type !== "provider.env-resolved") return event;

  const values = event.entries.flatMap((entry) =>
    typeof entry.value === "string" ? [entry.value] : [],
  );

  return {
    ...event,
    entries: event.entries.map((entry): (typeof event.entries)[number] => ({
      ...entry,
      value: { masked: true },
      ...(entry.reason === undefined
        ? {}
        : { reason: redactCredentialText(entry.reason, values) }),
    })),
  };
}
