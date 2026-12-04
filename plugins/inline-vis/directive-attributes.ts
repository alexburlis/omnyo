export type DirectiveAttributes = Readonly<Record<string, string>>;

const attributeKey = /^[A-Za-z_:][\w:.-]*/u;

const unquotedAttributeValue = /^[^\s"'<=>`}]+/u;

const leadingSpace = /^[ \t]*/u;

const nextAttribute = /^[ \t]+[A-Za-z_:][\w:.-]*[ \t]*=/u;

const bracketDirectiveSource = /^::([A-Za-z][\w-]*)\[(.*)\]$/su;

function decodeDirectiveEntities(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&apos;", "'");
}

function isQuotedValueClose(rest: string): boolean {
  return /^[ \t]*$/u.test(rest) || nextAttribute.test(rest);
}

/**
 * Parses key="value", key='value', or key=value pairs from a directive's
 * attribute body. When `requireAssignments` is true, bare tokens without `=`
 * or empty bodies are rejected so plain labels are not mistaken for attributes.
 */
export function parseDirectiveAttributeBody(
  body: string,
  requireAssignments = false,
): Record<string, string> | null {
  const parsed: Record<string, string> = {};
  let index = 0;
  let count = 0;

  while (index < body.length) {
    const space = leadingSpace.exec(body.slice(index))?.[0] ?? "";
    index += space.length;

    if (index >= body.length) break;

    const key = attributeKey.exec(body.slice(index))?.[0];

    if (key === undefined) return null;
    index += key.length;

    if (body[index] !== "=") {
      if (requireAssignments) return null;

      if (index < body.length && !/[ \t]/u.test(body[index] ?? "")) {
        return null;
      }

      parsed[key] = "";
      count += 1;
      continue;
    }

    index += 1;
    const marker = body[index];

    if (marker !== '"' && marker !== "'") {
      const value = unquotedAttributeValue.exec(body.slice(index))?.[0];

      if (value === undefined) return null;
      parsed[key] = decodeDirectiveEntities(value);
      index += value.length;
      count += 1;
      continue;
    }

    index += 1;
    let value = "";
    let closed = false;

    while (index < body.length) {
      const character = body[index];

      if (character === "\\" && index + 1 < body.length) {
        const next = body[index + 1];

        if (next === marker || next === "\\") {
          value += next;
          index += 2;
          continue;
        }
      }

      if (character === marker) {
        if (isQuotedValueClose(body.slice(index + 1))) {
          index += 1;
          closed = true;
          break;
        }
      }

      value += character;
      index += 1;
    }

    if (!closed) return null;
    parsed[key] = decodeDirectiveEntities(value);
    count += 1;
  }

  if (requireAssignments && count === 0) return null;

  return parsed;
}

/**
 * Recovers directive attributes from `::name[key="value" ...]` source when the
 * host markdown parser treated square brackets as directive text instead of attributes.
 */
export function resolveDirectiveAttributes(
  expectedName: string,
  attributes: DirectiveAttributes,
  source: string,
): DirectiveAttributes {
  if (Object.keys(attributes).length > 0) return attributes;

  const match = bracketDirectiveSource.exec(source.trim());

  if (!match || match[1] !== expectedName) return attributes;

  return parseDirectiveAttributeBody(match[2] ?? "", true) ?? attributes;
}
