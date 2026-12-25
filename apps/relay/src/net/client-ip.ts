import type { IncomingHttpHeaders } from "node:http";
import type { EdgeConfig } from "../config.js";
import {
  CLIENT_IP_HEADER,
  type ClientConnection,
  type ClientIpSource,
  INBOUND_CLIENT_IP_HEADERS,
} from "../contracts.js";
import type { EdgeRequest } from "./edge-responses.js";
import { proxiedClientOf } from "./proxy-protocol.js";

const IPV6_GROUPS = 8;

const IPV4_MAPPED_MARKER = 0xffff;

export interface ClientAddressKeys {
  readonly clientKey: string;
  readonly siteKey: string | null;
}

type ParsedAddress =
  | { readonly family: 4; readonly address: string }
  | { readonly family: 6; readonly words: readonly number[] };

function parseIpv4Quad(value: string): number | null {
  const parts = value.split(".");

  if (parts.length !== 4) return null;
  let result = 0;

  for (const part of parts) {
    if (
      part.length === 0 ||
      part.length > 3 ||
      (part.length > 1 && part.charCodeAt(0) === 48)
    ) {
      return null;
    }

    let octet = 0;

    for (let index = 0; index < part.length; index += 1) {
      const digit = part.charCodeAt(index) - 48;

      if (digit < 0 || digit > 9) return null;
      octet = octet * 10 + digit;
    }

    if (octet > 255) return null;
    result = (result << 8) | octet;
  }

  return result >>> 0;
}

function parseHexGroup(value: string, start: number, end: number): number {
  const length = end - start;

  if (length === 0 || length > 4) return -1;
  let group = 0;

  for (let index = start; index < end; index += 1) {
    const code = value.charCodeAt(index);
    let nibble: number;

    if (code >= 48 && code <= 57) nibble = code - 48;
    else if (code >= 97 && code <= 102) nibble = code - 87;
    else if (code >= 65 && code <= 70) nibble = code - 55;
    else return -1;

    group = (group << 4) | nibble;
  }

  return group;
}

function parseIpv6Segment(
  value: string,
  start: number,
  end: number,
  allowIpv4: boolean,
  out: number[],
): boolean {
  if (start === end) return true;
  let cursor = start;

  while (cursor < end) {
    const nextColon = value.indexOf(":", cursor);
    const tokenEnd = nextColon === -1 || nextColon > end ? end : nextColon;
    const isLast = tokenEnd === end;

    if (allowIpv4 && isLast) {
      const dot = value.indexOf(".", cursor);

      if (dot !== -1 && dot < tokenEnd) {
        const quad = parseIpv4Quad(value.slice(cursor, tokenEnd));

        if (quad === null) return false;
        out.push((quad >>> 16) & 0xffff, quad & 0xffff);

        return true;
      }
    }

    const group = parseHexGroup(value, cursor, tokenEnd);

    if (group === -1) return false;
    out.push(group);

    if (isLast) return true;
    cursor = tokenEnd + 1;

    if (cursor === end) return false;
  }

  return true;
}

function parseIpv6Words(value: string): number[] | null {
  if (value.length < 2 || value.length > 45) return null;
  const doubleColon = value.indexOf("::");

  if (doubleColon === -1) {
    const words: number[] = [];

    if (!parseIpv6Segment(value, 0, value.length, true, words)) return null;

    return words.length === IPV6_GROUPS ? words : null;
  }

  if (value.indexOf("::", doubleColon + 2) !== -1) return null;
  const head: number[] = [];

  if (!parseIpv6Segment(value, 0, doubleColon, false, head)) return null;
  const tail: number[] = [];

  if (!parseIpv6Segment(value, doubleColon + 2, value.length, true, tail)) {
    return null;
  }

  const zeros = IPV6_GROUPS - head.length - tail.length;

  if (zeros < 1) return null;
  const words = new Array<number>(IPV6_GROUPS);

  for (let index = 0; index < head.length; index += 1) {
    words[index] = head[index] ?? 0;
  }

  for (let index = 0; index < zeros; index += 1) {
    words[head.length + index] = 0;
  }

  for (let index = 0; index < tail.length; index += 1) {
    words[head.length + zeros + index] = tail[index] ?? 0;
  }

  return words;
}

function mappedIpv4FromWords(words: readonly number[]): string | null {
  const [w0 = 0, w1 = 0, w2 = 0, w3 = 0, w4 = 0, w5 = 0, w6 = 0, w7 = 0] =
    words;

  if (
    w0 !== 0 ||
    w1 !== 0 ||
    w2 !== 0 ||
    w3 !== 0 ||
    w4 !== 0 ||
    w5 !== IPV4_MAPPED_MARKER
  ) {
    return null;
  }

  return `${w6 >>> 8}.${w6 & 0xff}.${w7 >>> 8}.${w7 & 0xff}`;
}

function formatIpv6Canonical(words: readonly number[]): string {
  let bestStart = -1;
  let bestLength = 0;
  let runStart = -1;

  for (let index = 0; index < IPV6_GROUPS; index += 1) {
    if (words[index] === 0) {
      if (runStart === -1) runStart = index;
    } else if (runStart !== -1) {
      const runLength = index - runStart;

      if (runLength > bestLength) {
        bestStart = runStart;
        bestLength = runLength;
      }

      runStart = -1;
    }
  }

  if (runStart !== -1) {
    const runLength = IPV6_GROUPS - runStart;

    if (runLength > bestLength) {
      bestStart = runStart;
      bestLength = runLength;
    }
  }

  if (bestLength < 2) {
    return words.map((word) => word.toString(16)).join(":");
  }

  const left = words
    .slice(0, bestStart)
    .map((word) => word.toString(16))
    .join(":");

  const right = words
    .slice(bestStart + bestLength)
    .map((word) => word.toString(16))
    .join(":");

  return `${left}::${right}`;
}

function parseAddressCandidate(address: string): ParsedAddress | null {
  const trimmed = address.trim();
  let candidate = trimmed;

  if (trimmed.charCodeAt(0) === 91) {
    const bracketed = /^\[([^\]]+)\](?::\d+)?$/u.exec(trimmed);

    if (bracketed === null) return null;
    candidate = bracketed[1] ?? "";
  }

  if (!candidate.includes(":")) {
    return parseIpv4Quad(candidate) === null
      ? null
      : { family: 4, address: candidate };
  }

  const words = parseIpv6Words(candidate);

  if (words === null) return null;
  const mapped = mappedIpv4FromWords(words);

  return mapped === null
    ? { family: 6, words }
    : { family: 4, address: mapped };
}

function normalizeAddress(address: string): string | null {
  const parsed = parseAddressCandidate(address);

  if (parsed === null) return null;

  return parsed.family === 4
    ? parsed.address
    : formatIpv6Canonical(parsed.words);
}

export function clientAddressKeys(value: string): ClientAddressKeys {
  const parsed = parseAddressCandidate(value);

  if (parsed === null) return { clientKey: value, siteKey: null };

  if (parsed.family === 4) {
    return { clientKey: parsed.address, siteKey: null };
  }

  const [w0 = 0, w1 = 0, w2 = 0, w3 = 0] = parsed.words;
  const p0 = w0.toString(16);
  const p1 = w1.toString(16);
  const p2 = w2.toString(16);

  return {
    clientKey: `${p0}:${p1}:${p2}:${w3.toString(16)}::/64`,
    siteKey: `${p0}:${p1}:${p2}::/48`,
  };
}

export function clientAddressKey(value: string): string {
  return clientAddressKeys(value).clientKey;
}

export function clientSiteKey(value: string): string | null {
  return clientAddressKeys(value).siteKey;
}

function headerValues(
  headers: IncomingHttpHeaders,
  name: string,
): readonly string[] {
  const value = headers[name];

  if (value === undefined) return [];

  return Array.isArray(value) ? value : [value];
}

export function rightmostForwardedFor(
  headers: IncomingHttpHeaders,
): string | null {
  const hops = headerValues(headers, "x-forwarded-for")
    .flatMap((value) => value.split(","))
    .map((hop) => hop.trim())
    .filter((hop) => hop !== "");

  const last = hops.at(-1);

  return last === undefined ? null : normalizeAddress(last);
}

export function createClientIpSource(edge: EdgeConfig): ClientIpSource {
  if (edge.clientIpSource === "proxy-protocol") {
    return {
      mode: "proxy-protocol",
      deriveClientIp(connection: ClientConnection) {
        const client = proxiedClientOf(connection.socket);

        return client === null ? null : normalizeAddress(client.address);
      },
    };
  }

  return {
    mode: "xff-rightmost",
    deriveClientIp(connection: ClientConnection) {
      return rightmostForwardedFor(connection.headers);
    },
  };
}

const STRIPPED = new Set<string>(INBOUND_CLIENT_IP_HEADERS);

export function applyClientIp(incoming: EdgeRequest, clientIp: string): void {
  const raw = incoming.rawHeaders;
  const kept: string[] = [];

  for (let index = 0; index + 1 < raw.length; index += 2) {
    const name = raw[index] ?? "";

    if (STRIPPED.has(name.toLowerCase())) continue;
    kept.push(name, raw[index + 1] ?? "");
  }

  kept.push(CLIENT_IP_HEADER, clientIp);
  raw.splice(0, raw.length, ...kept);

  for (const name of INBOUND_CLIENT_IP_HEADERS) {
    delete incoming.headers[name];
  }

  incoming.headers[CLIENT_IP_HEADER] = clientIp;
}

export function prepareIncomingClientIp(
  incoming: EdgeRequest,
  source: ClientIpSource,
): string | null {
  const clientIp = source.deriveClientIp({
    socket: incoming.socket,
    headers: incoming.headers,
  });

  if (clientIp === null) return null;
  applyClientIp(incoming, clientIp);

  return clientIp;
}
