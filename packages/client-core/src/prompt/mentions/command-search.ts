import {
  providerCommandSection,
  providerCommandSectionRank,
  type ProviderCommandSection,
} from "@omnyo/server-contract";
import type { ProviderCommandSuggestion } from "./types.js";

interface NormalizedAuthor {
  raw: string;
  lower: string;
  compact: string;
  tokens: string[];
}

interface SearchMetadata {
  canonicalName: string;
  bareName: string;
  names: string[];
  compactNames: string[];
  nameTokens: string[];
  authors: NormalizedAuthor[];
  description: string;
  descriptionTokens: string[];
  hint: string;
  hintTokens: string[];
}

interface ParsedQuery {
  raw: string;
  compact: string;
  tokens: string[];
}

interface CommandMatchScore {
  tier: number;
  subScore: number;
  matchedAuthor: string | null;
}

const SEPARATOR_PATTERN = /[-_:\s./]+/gu;

const SPLIT_TOKEN_PATTERN = /[-_:\s./]+/u;

const NEGATIVE_INF = -1_000_000_000;

const commandSearchMetadata = new WeakMap<
  ProviderCommandSuggestion,
  SearchMetadata
>();

const commandMatchCache = new WeakMap<
  ProviderCommandSuggestion,
  { query: string; score: CommandMatchScore | null }
>();

function stripSeparators(value: string): string {
  return value.replace(SEPARATOR_PATTERN, "");
}

function tokenize(value: string): string[] {
  const parts = value.split(SPLIT_TOKEN_PATTERN);
  const tokens: string[] = [];

  for (const part of parts) {
    if (part.length > 0) {
      tokens.push(part);
    }
  }

  return tokens;
}

function isSeparatorCode(code: number): boolean {
  return (
    code === 0x2d ||
    code === 0x5f ||
    code === 0x3a ||
    code === 0x2f ||
    code === 0x2e ||
    code === 0x20
  );
}

function parseQuery(query: string): ParsedQuery {
  const raw = query.trim().toLowerCase();

  return {
    raw,
    compact: stripSeparators(raw),
    tokens: raw.length === 0 ? [] : tokenize(raw),
  };
}

function getSearchMetadata(
  suggestion: ProviderCommandSuggestion,
): SearchMetadata {
  const cached = commandSearchMetadata.get(suggestion);

  if (cached !== undefined) {
    return cached;
  }

  const canonicalName = suggestion.name.toLowerCase();

  const separator =
    suggestion.source === "skill" ? canonicalName.lastIndexOf(":") : -1;

  const bareName =
    separator < 0 ? canonicalName : canonicalName.slice(separator + 1);

  const names = separator < 0 ? [canonicalName] : [canonicalName, bareName];

  const compactNames: string[] = [];

  for (const name of names) {
    const compact = stripSeparators(name);

    if (compact.length > 0 && !compactNames.includes(compact)) {
      compactNames.push(compact);
    }
  }

  const authors: NormalizedAuthor[] = [];

  for (const rawAuthor of suggestion.authors ?? []) {
    const trimmed = rawAuthor.trim();

    if (trimmed.length === 0) {
      continue;
    }

    const lower = trimmed.toLowerCase();

    authors.push({
      raw: trimmed,
      lower,
      compact: stripSeparators(lower),
      tokens: tokenize(lower),
    });
  }

  const description = [
    suggestion.description,
    ...(suggestion.skillChoices?.flatMap((choice) => [
      choice.description,
      choice.label,
    ]) ?? []),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  const hint = suggestion.argumentHint?.toLowerCase() ?? "";

  const metadata: SearchMetadata = {
    canonicalName,
    bareName,
    names,
    compactNames,
    nameTokens: tokenize(canonicalName),
    authors,
    description,
    descriptionTokens: description.length > 0 ? tokenize(description) : [],
    hint,
    hintTokens: hint.length > 0 ? tokenize(hint) : [],
  };

  commandSearchMetadata.set(suggestion, metadata);

  return metadata;
}

function isWithinEditDistanceOne(a: string, b: string): boolean {
  if (a === b) {
    return true;
  }

  const lenA = a.length;
  const lenB = b.length;

  if (lenA < 4 || lenB < 4 || Math.abs(lenA - lenB) > 1) {
    return false;
  }

  if (lenA === lenB) {
    let firstMismatch = -1;

    for (let index = 0; index < lenA; index += 1) {
      if (a.charCodeAt(index) === b.charCodeAt(index)) {
        continue;
      }

      if (firstMismatch === -1) {
        firstMismatch = index;
        continue;
      }

      if (
        index === firstMismatch + 1 &&
        a.charCodeAt(firstMismatch) === b.charCodeAt(index) &&
        a.charCodeAt(index) === b.charCodeAt(firstMismatch)
      ) {
        for (let tail = index + 1; tail < lenA; tail += 1) {
          if (a.charCodeAt(tail) !== b.charCodeAt(tail)) {
            return false;
          }
        }

        return true;
      }

      for (let tail = index + 1; tail < lenA; tail += 1) {
        if (a.charCodeAt(tail) !== b.charCodeAt(tail)) {
          return false;
        }
      }

      return false;
    }

    return true;
  }

  const shorter = lenA < lenB ? a : b;
  const longer = lenA < lenB ? b : a;
  let shortIndex = 0;
  let longIndex = 0;
  let skipped = false;

  while (shortIndex < shorter.length && longIndex < longer.length) {
    if (shorter.charCodeAt(shortIndex) === longer.charCodeAt(longIndex)) {
      shortIndex += 1;
      longIndex += 1;
      continue;
    }

    if (skipped) {
      return false;
    }

    skipped = true;
    longIndex += 1;
  }

  return true;
}

function isWordBoundaryAt(text: string, index: number): boolean {
  return index === 0 || isSeparatorCode(text.charCodeAt(index - 1));
}

function bestWordAnchoredSubsequence(
  query: string,
  text: string,
): number[] | null {
  const qLen = query.length;
  const tLen = text.length;

  if (qLen === 0 || qLen > tLen) {
    return null;
  }

  let checkIndex = 0;

  for (let index = 0; index < tLen && checkIndex < qLen; index += 1) {
    if (text.charCodeAt(index) === query.charCodeAt(checkIndex)) {
      checkIndex += 1;
    }
  }

  if (checkIndex < qLen) {
    return null;
  }

  const dp: number[][] = Array.from({ length: qLen }, () =>
    new Array<number>(tLen).fill(NEGATIVE_INF),
  );

  const prev: number[][] = Array.from({ length: qLen }, () =>
    new Array<number>(tLen).fill(-1),
  );

  const row0 = dp[0];

  if (row0 === undefined) {
    return null;
  }

  for (let j = 0; j < tLen; j += 1) {
    if (
      text.charCodeAt(j) === query.charCodeAt(0) &&
      isWordBoundaryAt(text, j)
    ) {
      row0[j] = 12 - j * 0.05;
    }
  }

  for (let i = 1; i < qLen; i += 1) {
    const prevRow = dp[i - 1];
    const currRow = dp[i];
    const currPrev = prev[i];

    if (!prevRow || !currRow || !currPrev) {
      continue;
    }

    let bestPrior = NEGATIVE_INF;
    let bestPriorIndex = -1;
    const targetCode = query.charCodeAt(i);

    for (let j = 0; j < tLen; j += 1) {
      if (text.charCodeAt(j) === targetCode) {
        const boundaryBonus = isWordBoundaryAt(text, j) ? 12 : 0;

        const contiguousScore =
          j > 0 && (prevRow[j - 1] ?? NEGATIVE_INF) > NEGATIVE_INF / 2
            ? (prevRow[j - 1] ?? NEGATIVE_INF) + 15
            : NEGATIVE_INF;

        const gappedScore =
          bestPriorIndex !== -1
            ? bestPrior + boundaryBonus - (j - bestPriorIndex) * 0.5
            : NEGATIVE_INF;

        if (
          contiguousScore >= gappedScore &&
          contiguousScore > NEGATIVE_INF / 2
        ) {
          currRow[j] = contiguousScore;
          currPrev[j] = j - 1;
        } else if (gappedScore > NEGATIVE_INF / 2) {
          currRow[j] = gappedScore;
          currPrev[j] = bestPriorIndex;
        }
      }

      const candidatePrior = prevRow[j] ?? NEGATIVE_INF;

      if (candidatePrior > bestPrior) {
        bestPrior = candidatePrior;
        bestPriorIndex = j;
      }
    }
  }

  const lastRow = dp[qLen - 1];

  if (lastRow === undefined) {
    return null;
  }

  let bestEnd = -1;
  let bestScore = NEGATIVE_INF / 2;

  for (let j = 0; j < tLen; j += 1) {
    const score = lastRow[j] ?? NEGATIVE_INF;

    if (score > bestScore) {
      bestScore = score;
      bestEnd = j;
    }
  }

  if (bestEnd === -1) {
    return null;
  }

  const positions = new Array<number>(qLen);
  let cursor = bestEnd;

  for (let i = qLen - 1; i >= 0; i -= 1) {
    positions[i] = cursor;
    cursor = prev[i]?.[cursor] ?? -1;
  }

  return positions;
}

function scoreTightFuzzyText(query: string, text: string): number | null {
  if (query.length < 2) {
    return null;
  }

  const positions = bestWordAnchoredSubsequence(query, text);

  if (positions === null || positions.length === 0) {
    return null;
  }

  const k = positions.length;
  const firstPos = positions[0] ?? 0;
  const lastPos = positions[k - 1] ?? 0;
  const span = lastPos - firstPos + 1;

  let boundaryHits = 0;
  let prefixRunChars = 0;
  let contiguousPairs = 0;
  let inPrefixRun = false;

  for (let idx = 0; idx < k; idx += 1) {
    const pos = positions[idx] ?? 0;
    const isBoundary = isWordBoundaryAt(text, pos);
    const isContiguous = idx > 0 && pos === (positions[idx - 1] ?? -2) + 1;

    if (isContiguous) {
      contiguousPairs += 1;
    }

    if (isBoundary) {
      boundaryHits += 1;
      inPrefixRun = true;
      prefixRunChars += 1;
    } else if (inPrefixRun && isContiguous) {
      prefixRunChars += 1;
    } else {
      inPrefixRun = false;
    }
  }

  let sepsInSpan = 0;

  for (let pos = firstPos; pos <= lastPos; pos += 1) {
    if (isSeparatorCode(text.charCodeAt(pos))) {
      sepsInSpan += 1;
    }
  }

  let maxSkippedWords = 0;

  if (boundaryHits === k && k >= 2) {
    for (let idx = 1; idx < k; idx += 1) {
      const start = (positions[idx - 1] ?? 0) + 1;
      const end = positions[idx] ?? 0;
      let wordStartsBetween = 0;

      for (let pos = start; pos < end; pos += 1) {
        if (
          isWordBoundaryAt(text, pos) &&
          !isSeparatorCode(text.charCodeAt(pos))
        ) {
          wordStartsBetween += 1;
        }
      }

      if (wordStartsBetween > maxSkippedWords) {
        maxSkippedWords = wordStartsBetween;
      }
    }

    if (maxSkippedWords <= 1) {
      return 300 - firstPos - span * 0.2;
    }
  }

  if (contiguousPairs >= 1 && prefixRunChars / k >= 0.6 && span <= k * 6) {
    return 250 + prefixRunChars * 2 - firstPos - span * 0.2;
  }

  if (sepsInSpan === 0 && span <= Math.max(k * 2 + 1, k + 3)) {
    return 220 - firstPos - span * 0.5;
  }

  if (
    boundaryHits >= Math.ceil(k / 2) &&
    span <= k * 4 &&
    (k <= 4 || contiguousPairs >= 1)
  ) {
    return 180 + boundaryHits * 5 - firstPos - span * 0.25;
  }

  return null;
}

function hasWordAlignedCompactMatch(
  tokens: readonly string[],
  compactQuery: string,
): boolean {
  if (compactQuery.length < 3) {
    return false;
  }

  for (let start = 0; start < tokens.length; start += 1) {
    let joined = "";

    for (let end = start; end < tokens.length; end += 1) {
      joined += tokens[end] ?? "";

      if (joined.startsWith(compactQuery)) {
        return true;
      }

      if (joined.length >= compactQuery.length) {
        break;
      }
    }
  }

  return false;
}

function tokenMatchesList(
  token: string,
  candidates: readonly string[],
): boolean {
  for (const candidate of candidates) {
    if (
      candidate === token ||
      candidate.startsWith(token) ||
      candidate.includes(token)
    ) {
      return true;
    }
  }

  return false;
}

function bestAuthorMatch(
  metadata: SearchMetadata,
  query: ParsedQuery,
): { author: string; score: number } | null {
  let best: { author: string; score: number } | null = null;

  for (const author of metadata.authors) {
    let score = 0;

    if (
      author.lower === query.raw ||
      (query.compact.length >= 2 && author.compact === query.compact)
    ) {
      score = 400;
    } else if (author.tokens.includes(query.raw)) {
      score = 320;
    } else if (author.tokens.some((token) => token.startsWith(query.raw))) {
      score = 260;
    } else if (
      query.raw.length >= 2 &&
      (author.lower.includes(query.raw) ||
        (query.compact.length >= 2 && author.compact.includes(query.compact)))
    ) {
      score = 200;
    }

    if (score > 0 && author.raw.includes(" ")) {
      score += 10;
    }

    if (score > 0 && (best === null || score > best.score)) {
      best = { author: author.raw, score };
    }
  }

  return best;
}

function scoreMultiTokenMatch(
  metadata: SearchMetadata,
  queryTokens: readonly string[],
): {
  inNameOnly: boolean;
  matchedAuthor: string | null;
  subScore: number;
} | null {
  if (queryTokens.length < 2) {
    return null;
  }

  let matchedNameCount = 0;
  let matchedAuthorName: string | null = null;

  for (const token of queryTokens) {
    const inName = tokenMatchesList(token, metadata.nameTokens);
    let tokenAuthor: string | null = null;

    for (const author of metadata.authors) {
      if (
        tokenMatchesList(token, author.tokens) ||
        author.lower.includes(token)
      ) {
        if (tokenAuthor === null || author.raw.includes(" ")) {
          tokenAuthor = author.raw;
        }
      }
    }

    const inDescOrHint =
      metadata.description.includes(token) || metadata.hint.includes(token);

    if (!inName && tokenAuthor === null && !inDescOrHint) {
      return null;
    }

    if (inName) {
      matchedNameCount += 1;
    }

    if (
      tokenAuthor !== null &&
      (matchedAuthorName === null || tokenAuthor.includes(" "))
    ) {
      matchedAuthorName = tokenAuthor;
    }
  }

  if (matchedNameCount === queryTokens.length) {
    return {
      inNameOnly: true,
      matchedAuthor: null,
      subScore: 150 - metadata.canonicalName.length * 0.1,
    };
  }

  if (matchedAuthorName !== null) {
    return {
      inNameOnly: false,
      matchedAuthor: matchedAuthorName,
      subScore: 180 + matchedNameCount * 20,
    };
  }

  return {
    inNameOnly: false,
    matchedAuthor: null,
    subScore: 80 + matchedNameCount * 10,
  };
}

function scoreTypoMatch(
  metadata: SearchMetadata,
  query: ParsedQuery,
): { matchedAuthor: string | null; subScore: number } | null {
  if (query.compact.length < 4) {
    return null;
  }

  if (
    isWithinEditDistanceOne(query.raw, metadata.bareName) ||
    isWithinEditDistanceOne(query.compact, metadata.compactNames[0] ?? "") ||
    metadata.compactNames.some((compact) =>
      isWithinEditDistanceOne(query.compact, compact),
    ) ||
    metadata.nameTokens.some((token) =>
      isWithinEditDistanceOne(query.raw, token),
    )
  ) {
    return {
      matchedAuthor: null,
      subScore: 140 - metadata.canonicalName.length * 0.1,
    };
  }

  let typoAuthor: string | null = null;

  for (const author of metadata.authors) {
    if (
      isWithinEditDistanceOne(query.raw, author.lower) ||
      isWithinEditDistanceOne(query.compact, author.compact) ||
      author.tokens.some((token) => isWithinEditDistanceOne(query.raw, token))
    ) {
      if (typoAuthor === null || author.raw.includes(" ")) {
        typoAuthor = author.raw;
      }
    }
  }

  if (typoAuthor !== null) {
    return {
      matchedAuthor: typoAuthor,
      subScore: 120 - metadata.canonicalName.length * 0.05,
    };
  }

  return null;
}

function computeMatchScore(
  suggestion: ProviderCommandSuggestion,
  parsedQuery: ParsedQuery,
): CommandMatchScore | null {
  if (parsedQuery.raw === "") {
    return { tier: 0, subScore: 0, matchedAuthor: null };
  }

  const metadata = getSearchMetadata(suggestion);
  const { raw, compact, tokens } = parsedQuery;

  if (metadata.canonicalName === raw) {
    return { tier: 0, subScore: 1000, matchedAuthor: null };
  }

  if (
    metadata.names.includes(raw) ||
    (compact.length >= 2 && metadata.compactNames.includes(compact))
  ) {
    return {
      tier: 1,
      subScore: metadata.names.includes(raw) ? 900 : 850,
      matchedAuthor: null,
    };
  }

  if (
    suggestion.source === "skill" &&
    metadata.canonicalName.startsWith("pstack:") &&
    compact.startsWith("poteto") &&
    "potetomode".startsWith(compact)
  ) {
    if (metadata.bareName === "poteto-mode") {
      return { tier: 2, subScore: 750, matchedAuthor: null };
    }

    return {
      tier: 2,
      subScore: metadata.bareName === "poteto-help" ? 650 : 600,
      matchedAuthor: null,
    };
  }

  const directPrefix = metadata.names.some((name) => name.startsWith(raw));

  const compactPrefix =
    compact.length >= 2 &&
    metadata.compactNames.some((name) => name.startsWith(compact));

  if (directPrefix || compactPrefix) {
    return {
      tier: 2,
      subScore:
        (directPrefix ? 700 : 650) - metadata.canonicalName.length * 0.1,
      matchedAuthor: null,
    };
  }

  const multiToken = scoreMultiTokenMatch(metadata, tokens);

  if (metadata.nameTokens.includes(raw)) {
    return {
      tier: 3,
      subScore: 580 - metadata.canonicalName.length * 0.1,
      matchedAuthor: null,
    };
  }

  if (metadata.nameTokens.some((token) => token.startsWith(raw))) {
    return {
      tier: 3,
      subScore: 540 - metadata.canonicalName.length * 0.1,
      matchedAuthor: null,
    };
  }

  if (multiToken?.inNameOnly === true) {
    return {
      tier: 3,
      subScore: 500 + multiToken.subScore,
      matchedAuthor: null,
    };
  }

  const directSubstring = metadata.names.some((name) => name.includes(raw));

  const compactSubstring =
    compact.length >= 3 &&
    (metadata.nameTokens.some((token) => token.includes(compact)) ||
      hasWordAlignedCompactMatch(metadata.nameTokens, compact));

  if (directSubstring || compactSubstring) {
    return {
      tier: 3,
      subScore:
        (directSubstring ? 460 : 420) - metadata.canonicalName.length * 0.1,
      matchedAuthor: null,
    };
  }

  const authorHit = bestAuthorMatch(metadata, parsedQuery);

  if (authorHit !== null) {
    return {
      tier: 4,
      subScore: authorHit.score - metadata.canonicalName.length * 0.05,
      matchedAuthor: authorHit.author,
    };
  }

  if (multiToken !== null && multiToken.matchedAuthor !== null) {
    return {
      tier: 4,
      subScore: multiToken.subScore,
      matchedAuthor: multiToken.matchedAuthor,
    };
  }

  if (compact.length >= 2) {
    let bestFuzzy: number | null = null;

    for (const candidateName of metadata.names) {
      const score = scoreTightFuzzyText(compact, candidateName);

      if (score !== null && (bestFuzzy === null || score > bestFuzzy)) {
        bestFuzzy = score;
      }
    }

    if (bestFuzzy !== null) {
      return { tier: 5, subScore: bestFuzzy, matchedAuthor: null };
    }
  }

  const typoHit = scoreTypoMatch(metadata, parsedQuery);

  if (typoHit !== null) {
    return {
      tier: 5,
      subScore: typoHit.subScore,
      matchedAuthor: typoHit.matchedAuthor,
    };
  }

  const descIndex = metadata.description.indexOf(raw);
  const hintIndex = metadata.hint.indexOf(raw);

  if (descIndex >= 0 || hintIndex >= 0) {
    const wordStartBonus =
      (descIndex >= 0 && isWordBoundaryAt(metadata.description, descIndex)) ||
      (hintIndex >= 0 && isWordBoundaryAt(metadata.hint, hintIndex))
        ? 50
        : 0;

    return {
      tier: 6,
      subScore: 100 + wordStartBonus - Math.max(0, descIndex) * 0.1,
      matchedAuthor: null,
    };
  }

  if (multiToken !== null) {
    return {
      tier: 6,
      subScore: multiToken.subScore,
      matchedAuthor: multiToken.matchedAuthor,
    };
  }

  return null;
}

function getCommandMatchScore(
  suggestion: ProviderCommandSuggestion,
  parsedQuery: ParsedQuery,
): CommandMatchScore | null {
  const cached = commandMatchCache.get(suggestion);

  if (cached !== undefined && cached.query === parsedQuery.raw) {
    return cached.score;
  }

  const score = computeMatchScore(suggestion, parsedQuery);
  commandMatchCache.set(suggestion, { query: parsedQuery.raw, score });

  return score;
}

function compareCommandSuggestionSections(
  left: ProviderCommandSuggestion,
  right: ProviderCommandSuggestion,
): number {
  return providerCommandSectionRank(left) - providerCommandSectionRank(right);
}

export function matchedCommandAuthor(
  suggestion: ProviderCommandSuggestion,
  query: string,
): string | null {
  const parsed = parseQuery(query);

  if (parsed.raw === "") {
    return null;
  }

  const score = getCommandMatchScore(suggestion, parsed);

  if (score === null || score.tier < 4) {
    return null;
  }

  return score.matchedAuthor;
}

export function filterCommandSuggestions(
  suggestions: readonly ProviderCommandSuggestion[],
  query: string,
): ProviderCommandSuggestion[] {
  const parsed = parseQuery(query);

  if (parsed.raw === "") {
    return [...suggestions];
  }

  return suggestions.filter(
    (suggestion) => getCommandMatchScore(suggestion, parsed) !== null,
  );
}

export function orderCommandSuggestions(
  suggestions: readonly ProviderCommandSuggestion[],
  query: string,
): ProviderCommandSuggestion[] {
  const parsed = parseQuery(query);

  const scores = new Map<ProviderCommandSuggestion, CommandMatchScore | null>(
    suggestions.map((item) => [
      item,
      parsed.raw === "" ? null : getCommandMatchScore(item, parsed),
    ]),
  );

  const ranked = [...suggestions].sort((left, right) => {
    if (parsed.raw === "") {
      return compareCommandSuggestionSections(left, right);
    }

    const leftScore = scores.get(left);
    const rightScore = scores.get(right);
    const leftTier = leftScore?.tier ?? 7;
    const rightTier = rightScore?.tier ?? 7;

    if (leftTier !== rightTier) {
      return leftTier - rightTier;
    }

    const sectionDiff = compareCommandSuggestionSections(left, right);

    if (sectionDiff !== 0) {
      return sectionDiff;
    }

    return (rightScore?.subScore ?? 0) - (leftScore?.subScore ?? 0);
  });

  const bySection = new Map<
    ProviderCommandSection,
    ProviderCommandSuggestion[]
  >();

  for (const suggestion of ranked) {
    const section = providerCommandSection(suggestion);
    const existing = bySection.get(section);

    if (existing) {
      existing.push(suggestion);
      continue;
    }

    bySection.set(section, [suggestion]);
  }

  return [...bySection.values()].flat();
}
