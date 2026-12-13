import { z } from "zod";

export const CONTENT_SEARCH_PAGE_SIZE = 50;

export const CONTENT_SEARCH_MAX_MATCHES = 500;

export const CONTENT_SEARCH_TTL_MS = 120_000;

const relative = z
  .string()
  .max(512)
  .refine(
    (value) =>
      value === "" ||
      (!/[\\:\u0000-\u001f]/u.test(value) &&
        value
          .split("/")
          .every((segment) => segment && segment !== "." && segment !== "..")),
    "Use a relative workspace path with forward slashes",
  );

export const contentSearchOperationSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("start"),
    query: z
      .string()
      .min(1)
      .max(240)
      .regex(/^[^\u0000\r\n]+$/u),
    matchCase: z.boolean(),
    folder: relative,
    include: relative,
    exclude: relative,
  }),
  z.strictObject({
    kind: z.literal("page"),
    offset: z
      .int()
      .nonnegative()
      .lt(CONTENT_SEARCH_MAX_MATCHES)
      .multipleOf(CONTENT_SEARCH_PAGE_SIZE),
  }),
  z.strictObject({
    kind: z.literal("open"),
    index: z.int().nonnegative().lt(CONTENT_SEARCH_MAX_MATCHES),
  }),
  z.strictObject({ kind: z.literal("cancel") }),
]);

export type ContentSearchOperation = z.infer<
  typeof contentSearchOperationSchema
>;

export type ContentSearchOptions = Extract<
  ContentSearchOperation,
  { kind: "start" }
>;

const matchSchema = z.strictObject({
  path: z
    .string()
    .min(1)
    .max(4096)
    .refine(
      (value) =>
        !/[\\:\u0000-\u001f]/u.test(value) &&
        value
          .split("/")
          .every((segment) => segment && segment !== "." && segment !== ".."),
    ),
  line: z.int().positive(),
  column: z.int().positive(),
  length: z.int().positive().max(240),
  excerpt: z
    .string()
    .max(480)
    .refine((text) => [...text].length <= 240),
  matchOffset: z.int().nonnegative().max(480),
});

export type ContentSearchMatch = z.infer<typeof matchSchema>;

const skippedSchema = z.strictObject({
  binary: z.int().nonnegative(),
  encoding: z.int().nonnegative(),
  symlink: z.int().nonnegative(),
  unreadable: z.int().nonnegative(),
  oversized: z.int().nonnegative(),
});

export const contentSearchResultSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("page"),
    reason: z.enum([
      "complete",
      "matches",
      "entries",
      "bytes",
      "time",
      "skipped",
    ]),
    matches: z.array(matchSchema).max(CONTENT_SEARCH_PAGE_SIZE),
    total: z.int().nonnegative().max(CONTENT_SEARCH_MAX_MATCHES),
    scanned: z.int().nonnegative(),
    skipped: skippedSchema,
  }),
  z.strictObject({ kind: z.literal("match"), match: matchSchema }),
  z.strictObject({ kind: z.literal("changed") }),
  z.strictObject({ kind: z.literal("expired") }),
  z.strictObject({ kind: z.literal("cancelled") }),
  z.strictObject({ kind: z.literal("busy") }),
  z.strictObject({ kind: z.literal("failed") }),
  z.strictObject({ kind: z.literal("timeout") }),
  z.strictObject({ kind: z.literal("unsupported") }),
]);

export type ContentSearchResult = z.infer<typeof contentSearchResultSchema>;

export type ContentSearchPage = Extract<ContentSearchResult, { kind: "page" }>;
