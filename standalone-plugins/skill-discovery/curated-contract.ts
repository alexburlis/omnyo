import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { packConfirmInput, packConfirmResult, packDigestSchema, packReviewResult } from "./pack.ts";

export const curatedMentionProviderId = "curated-skill";

export const curatedEntrySchema = z
  .object({
    id: z.string().min(1).max(160),
    name: z.string().min(1).max(120),
    publisher: z.string().min(1).max(120),
    description: z.string().min(1).max(2048),
    sourceUrl: z.url(),
    license: z.string().min(1).max(120),
    useOnce: z.boolean(),
  })
  .strict();

export type CuratedEntry = z.infer<typeof curatedEntrySchema>;

export const catalogSelection = z
  .object({
    id: curatedEntrySchema.shape.id,
    generation: packDigestSchema,
  })
  .strict();

export const catalogReviewInput = catalogSelection.extend({
  projectId: z.string().min(1).max(128),
  environmentId: z.string().min(1).max(128).nullable(),
});

export const curatedRpc = defineRpcContract({
  catalogGet: {
    input: z.object({}).strict(),
    output: z.object({
      generation: packDigestSchema,
      entries: z.array(curatedEntrySchema).max(200),
    }),
  },
  catalogPrepare: {
    input: catalogSelection,
    output: z.object({ reference: z.uuid() }),
  },
  catalogReview: {
    input: catalogReviewInput,
    output: packReviewResult.extend({
      useOnceReference: z.uuid().nullable(),
    }),
  },
  catalogConfirm: {
    input: packConfirmInput,
    output: packConfirmResult.omit({ collectionId: true }),
  },
});

const commonSearchWords = new Set([
  "a",
  "an",
  "and",
  "for",
  "from",
  "how",
  "i",
  "in",
  "me",
  "my",
  "of",
  "on",
  "skill",
  "skills",
  "the",
  "to",
  "up",
  "using",
  "with",
]);

function searchWords(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function similarWord(query: string, word: string) {
  const extra = word.length - query.length;

  if (query.length < 4 || extra < -1 || extra > (query.length >= 7 ? 2 : 1)) return false;

  const mismatch = [...query].findIndex((character, index) => character !== word[index]);

  if (mismatch === -1) return true;

  const tail = query.slice(mismatch);
  const candidate = word.slice(mismatch);

  if (extra > 0) return tail === candidate.slice(extra);

  if (extra < 0) return tail.slice(1) === candidate;

  return (
    tail.slice(1) === candidate.slice(1) ||
    (tail[0] === candidate[1] && tail[1] === candidate[0] && tail.slice(2) === candidate.slice(2))
  );
}

export function searchInstalled<
  T extends { name: string; description?: string | null; filePath?: string },
>(items: readonly T[], query: string, limit = 30): T[] {
  const cap = Math.max(0, Math.min(200, Math.floor(limit)));
  const text = query.trim().toLowerCase().slice(0, 256);

  if (text.length === 0) return items.slice(0, cap);

  const words = [...new Set(searchWords(text))];
  const compactQuery = words.join("");
  const matchPath = /[/\\.]/u.test(text);
  const matches: { item: T; tier: number; score: number; index: number }[] = [];

  for (const [index, item] of items.entries()) {
    const nameLower = item.name.toLowerCase();
    const nameWords = searchWords(nameLower);
    const compactName = nameWords.join("");
    const descriptionLower = (item.description ?? "").toLowerCase();
    const descWords = descriptionLower.length > 0 ? searchWords(descriptionLower) : [];
    const pathLower = matchPath ? (item.filePath ?? "").toLowerCase() : "";

    if (nameLower === text) {
      matches.push({ item, tier: 0, score: 1000, index });
      continue;
    }

    if (
      nameLower.startsWith(text) ||
      (compactQuery.length >= 2 && compactName.startsWith(compactQuery))
    ) {
      matches.push({ item, tier: 1, score: 800 - nameLower.length * 0.1, index });
      continue;
    }

    if (
      words.length > 0 &&
      words.every((word) => nameWords.some((part) => part === word || part.startsWith(word)))
    ) {
      const exactCount = words.filter((word) => nameWords.includes(word)).length;
      matches.push({
        item,
        tier: 2,
        score: 600 + exactCount * 10 - nameLower.length * 0.1,
        index,
      });
      continue;
    }

    if (
      nameLower.includes(text) ||
      (compactQuery.length >= 3 && compactName.includes(compactQuery))
    ) {
      matches.push({ item, tier: 3, score: 400 - nameLower.length * 0.1, index });
      continue;
    }

    if (matchPath && pathLower.includes(text)) {
      matches.push({ item, tier: 4, score: 300 - pathLower.length * 0.05, index });
      continue;
    }

    if (
      words.length > 0 &&
      words.every(
        (word) =>
          nameWords.some((part) => part.includes(word)) ||
          descWords.some((part) => part === word || part.startsWith(word)),
      )
    ) {
      const descExact = words.filter((word) => descWords.includes(word)).length;
      matches.push({ item, tier: 5, score: 200 + descExact * 10, index });
      continue;
    }

    if (
      words.length > 0 &&
      words.every((word) => nameWords.some((part) => similarWord(word, part)))
    ) {
      matches.push({ item, tier: 6, score: 100 - nameLower.length * 0.1, index });
    }
  }

  matches.sort(
    (left, right) => left.tier - right.tier || right.score - left.score || left.index - right.index,
  );

  return matches.slice(0, cap).map((match) => match.item);
}

export function searchCurated(
  entries: readonly CuratedEntry[],
  query: string,
  limit = 30,
): CuratedEntry[] {
  const text = query.trim().toLowerCase().slice(0, 256);
  const rawWords = [...new Set(searchWords(text))];
  const filteredWords = rawWords.filter((word) => !commonSearchWords.has(word));
  const words = filteredWords.length > 0 ? filteredWords : rawWords;
  const exactSource = /^(?:https?:\/\/\S+|[\w.-]+(?:\/[\w.-]+)+)$/u.test(text);
  const matches: { entry: CuratedEntry; score: number; index: number }[] = [];

  for (const [index, entry] of entries.entries()) {
    const id = entry.id.toLowerCase();
    const name = entry.name.toLowerCase();

    if (id === text || name === text || entry.sourceUrl.toLowerCase() === text) {
      matches.push({ entry, score: 1000, index });
      continue;
    }

    if (exactSource) continue;

    const nameWords = searchWords(name);
    const details = searchWords(`${entry.publisher} ${entry.description}`);

    const scores = words.map<number>((word) => {
      if (nameWords.includes(word)) return 8;

      if (nameWords.some((part) => part.startsWith(word))) return 6;

      if (details.includes(word)) return 4;

      if (nameWords.some((part) => similarWord(word, part))) return 3;

      if (word.length >= 4 && details.some((part) => part.startsWith(word))) return 2;

      if (details.some((part) => similarWord(word, part))) return 1;

      return 0;
    });

    const matched = scores.filter((score) => score > 0).length;

    if (matched < Math.ceil(words.length / 2) && !scores.includes(8)) continue;

    matches.push({
      entry,
      score: 10 * matched + scores.reduce((total, score) => total + score, 0),
      index,
    });
  }

  matches.sort((left, right) => right.score - left.score || left.index - right.index);

  return matches
    .slice(0, Math.max(0, Math.min(200, Math.floor(limit))))
    .map((match) => match.entry);
}
