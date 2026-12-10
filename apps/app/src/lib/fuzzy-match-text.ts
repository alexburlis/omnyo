import { Fzf } from "fzf";
import type { FzfResultItem, Selector, Tiebreaker } from "fzf";

type FuzzyTextGetter<T> = (item: T) => string;

type FuzzyTextAliasesGetter<T> = (item: T) => readonly string[];

interface FuzzyMatch<T> {
  item: T;
  score: number;
  positions: number[];
}

interface FuzzyMatchTextArgs<T> {
  items: readonly T[];
  query: string;
  getText: FuzzyTextGetter<T>;
  getAliases?: FuzzyTextAliasesGetter<T>;
  limit: number;
}

interface NormalizedTextCandidate<T> {
  item: T;
  itemIndex: number;
  text: string;
  textIndex: number;
  isAlias: boolean;
}

interface RankedTextMatch<T> {
  item: T;
  itemIndex: number;
  text: string;
  textIndex: number;
  positions: number[];
  score: number;
  start: number;
}

interface ComparableValues {
  query: string;
  value: string;
}

const FUZZY_MATCH_QUERY_MAX_LENGTH = 256;

const TEXT_RELEVANCE_SCORE = {
  exact: 20_000,
  prefix: 15_000,
  contains: 10_000,
  subsequence: 5_000,
};

const PRIMARY_TEXT_SCORE = 1_000_000;

function byPathStartAsc<T>(
  left: FzfResultItem<T>,
  right: FzfResultItem<T>,
): number {
  return left.start - right.start;
}

function byPathLengthAsc<T>(
  left: FzfResultItem<T>,
  right: FzfResultItem<T>,
  selector: Selector<T>,
): number {
  return selector(left.item).length - selector(right.item).length;
}

function getCaseInsensitiveComparableValues(
  query: string,
  value: string,
): ComparableValues {
  return {
    query: query.toLowerCase(),
    value: value.toLowerCase(),
  };
}

function isSubsequence(query: string, value: string): boolean {
  let queryIndex = 0;

  for (const char of value) {
    if (char === query[queryIndex]) {
      queryIndex += 1;
    }

    if (queryIndex === query.length) {
      return true;
    }
  }

  return query.length === 0;
}

function rankedMatchesToFuzzyMatches<T>(
  matches: readonly FuzzyMatch<T>[],
  limit: number,
): FuzzyMatch<T>[] {
  return matches.slice(0, limit).map((match) => ({
    item: match.item,
    score: match.score,
    positions: match.positions,
  }));
}

function getTextRelevanceBonus(text: string, query: string): number {
  const comparable = getCaseInsensitiveComparableValues(query, text);

  if (comparable.value === comparable.query) {
    return TEXT_RELEVANCE_SCORE.exact;
  }

  if (comparable.value.startsWith(comparable.query)) {
    return TEXT_RELEVANCE_SCORE.prefix;
  }

  if (comparable.value.includes(comparable.query)) {
    return TEXT_RELEVANCE_SCORE.contains;
  }

  if (isSubsequence(comparable.query, comparable.value)) {
    return TEXT_RELEVANCE_SCORE.subsequence;
  }

  return 0;
}

function getTextCandidates<T>(
  items: readonly T[],
  getText: FuzzyTextGetter<T>,
  getAliases: FuzzyTextAliasesGetter<T> | undefined,
): NormalizedTextCandidate<T>[] {
  const candidates: NormalizedTextCandidate<T>[] = [];
  let itemIndex = 0;

  for (const item of items) {
    const text = getText(item);

    if (text.length > 0) {
      candidates.push({
        item,
        itemIndex,
        text,
        textIndex: 0,
        isAlias: false,
      });
    }

    const aliases = getAliases?.(item) ?? [];
    let aliasIndex = 0;

    for (const alias of aliases) {
      if (alias.length > 0) {
        candidates.push({
          item,
          itemIndex,
          text: alias,
          textIndex: aliasIndex + 1,
          isAlias: true,
        });
      }

      aliasIndex += 1;
    }

    itemIndex += 1;
  }

  return candidates;
}

function compareRankedTextMatches<T>(
  left: RankedTextMatch<T>,
  right: RankedTextMatch<T>,
): number {
  if (left.score !== right.score) {
    return right.score - left.score;
  }

  if (left.start !== right.start) {
    return left.start - right.start;
  }

  if (left.textIndex !== right.textIndex) {
    return left.textIndex - right.textIndex;
  }

  if (left.text.length !== right.text.length) {
    return left.text.length - right.text.length;
  }

  if (left.text < right.text) {
    return -1;
  }

  if (left.text > right.text) {
    return 1;
  }

  return left.itemIndex - right.itemIndex;
}

function rankTextQueryMatches<T>(
  candidates: readonly NormalizedTextCandidate<T>[],
  query: string,
): RankedTextMatch<T>[] {
  const tiebreakers: Tiebreaker<NormalizedTextCandidate<T>>[] = [
    byPathStartAsc,
    byPathLengthAsc,
  ];

  const matcher = new Fzf<readonly NormalizedTextCandidate<T>[]>(candidates, {
    selector: (candidate: NormalizedTextCandidate<T>) => candidate.text,
    casing: "case-insensitive",
    forward: true,
    tiebreakers,
  });

  const matches: FzfResultItem<NormalizedTextCandidate<T>>[] =
    matcher.find(query);

  return matches
    .map((match) => ({
      item: match.item.item,
      itemIndex: match.item.itemIndex,
      text: match.item.text,
      textIndex: match.item.textIndex,
      positions: [...match.positions].sort((left, right) => left - right),
      score:
        match.score +
        getTextRelevanceBonus(match.item.text, query) +
        (match.item.isAlias ? 0 : PRIMARY_TEXT_SCORE),
      start: match.start,
    }))
    .sort(compareRankedTextMatches);
}

function mergeRankedTextMatches<T>(
  matches: readonly RankedTextMatch<T>[],
): RankedTextMatch<T>[] {
  const matchesByItemIndex = new Map<number, RankedTextMatch<T>>();

  for (const match of matches) {
    const existing = matchesByItemIndex.get(match.itemIndex);

    if (!existing || compareRankedTextMatches(match, existing) < 0) {
      matchesByItemIndex.set(match.itemIndex, match);
    }
  }

  return [...matchesByItemIndex.values()].sort(compareRankedTextMatches);
}

export function fuzzyMatchText<T>(
  args: FuzzyMatchTextArgs<T>,
): FuzzyMatch<T>[] {
  if (args.limit <= 0) {
    return [];
  }

  const query = args.query.trim();

  if (!query) {
    return args.items.slice(0, args.limit).map((item) => ({
      item,
      score: 0,
      positions: [],
    }));
  }

  if (query.length > FUZZY_MATCH_QUERY_MAX_LENGTH) {
    return [];
  }

  return rankedMatchesToFuzzyMatches(
    mergeRankedTextMatches(
      rankTextQueryMatches(
        getTextCandidates(args.items, args.getText, args.getAliases),
        query,
      ),
    ),
    args.limit,
  );
}
