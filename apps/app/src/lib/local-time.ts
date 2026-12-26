const FORMATS = {
  monthDay: { month: "short", day: "numeric" },
  yearMonthDay: { month: "short", day: "numeric", year: "numeric" },
  clock: { hour: "numeric", minute: "2-digit" },
  fullLong: { dateStyle: "full", timeStyle: "long" },
  fullShort: { dateStyle: "full", timeStyle: "short" },
} as const;

type Format = keyof typeof FORMATS;

const formatters = new Map<Format, Intl.DateTimeFormat>();

export function formatLocalTimestamp(date: Date, style: Format): string {
  if (Number.isNaN(date.getTime())) return date.toString();

  let formatter = formatters.get(style);

  if (!formatter) {
    formatter = new Intl.DateTimeFormat(undefined, FORMATS[style]);

    if (formatters.size === 0) queueMicrotask(() => formatters.clear());
    formatters.set(style, formatter);
  }

  return formatter.format(date);
}
