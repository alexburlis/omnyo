import { z } from "zod";

export const fileLineRangeSchema = z
  .object({
    start: z.number().int().positive(),
    end: z.number().int().positive(),
  })
  .strict()
  .refine(({ start, end }) => end >= start);

export type FileLineRange = z.infer<typeof fileLineRangeSchema>;

export function parseFileLineRange(value: string): FileLineRange | undefined {
  const match = /^([1-9]\d*):([1-9]\d*)$/u.exec(value);

  const range = fileLineRangeSchema.safeParse({
    start: Number(match?.[1]),
    end: Number(match?.[2]),
  });

  return range.data;
}

export function locateFileLineRange(
  source: string | Uint8Array,
  range: FileLineRange,
) {
  const nextNewline =
    typeof source === "string"
      ? (offset: number) => source.indexOf("\n", offset)
      : (offset: number) => source.indexOf(0x0a, offset);

  let totalLines = 0;
  let start = source.length;
  let end = source.length;

  for (let offset = 0; offset < source.length;) {
    totalLines++;

    if (totalLines === range.start) start = offset;

    const newline = nextNewline(offset);
    offset = newline < 0 ? source.length : newline + 1;

    if (totalLines === range.end) end = offset;
  }

  return {
    start,
    end,
    linePage: {
      omittedBefore: Math.min(range.start - 1, totalLines),
      omittedAfter: Math.max(totalLines - range.end, 0),
      totalLines,
    },
  };
}
