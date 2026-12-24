import type { Values, View } from "./reply-spec";
import { evaluate } from "./reply-spec";

const numberFormat = new Intl.NumberFormat(undefined, {
  maximumSignificantDigits: 10,
});

function measure(value: number, unit?: string) {
  return numberFormat.format(value) + (unit ? " " + unit : "");
}

function ChatSample({
  shade,
  ink,
  view,
  original,
}: {
  shade: number;
  ink: number;
  view: Extract<View, { type: "chat" }>;
  original: boolean;
}) {
  return (
    <div
      className="min-w-0 flex-1 p-3 text-sm [overflow-wrap:anywhere]"
      style={{
        backgroundColor:
          "color-mix(in oklab, var(--material-onyx-canvas), black " +
          shade +
          "%)",
        color: "var(--material-onyx-ink)",
      }}
    >
      <div className="mb-3 text-xs opacity-80">
        {original ? "Original" : "Preview"}
      </div>
      <div
        className="ml-auto w-fit max-w-[90%] rounded-2xl px-3 py-2"
        style={{
          backgroundColor:
            "color-mix(in oklch, var(--material-onyx-ink) " +
            ink +
            "%, var(--material-onyx-canvas))",
        }}
      >
        {view.message}
      </div>
      <div className="mt-3">{view.reply}</div>
    </div>
  );
}

export function ReplyView({
  view,
  values,
  original,
}: {
  view: View;
  values: Values;
  original: Values;
}) {
  switch (view.type) {
    case "chat":
      return (
        <div className="flex gap-px overflow-hidden rounded-xl border border-border bg-border">
          {[original, values].map((v, index) => (
            <ChatSample
              key={index}
              shade={Number(v[view.darken])}
              ink={Number(v[view.ink])}
              view={view}
              original={index === 0}
            />
          ))}
        </div>
      );
    case "table":
      return (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-left text-xs tabular-nums">
            <thead>
              <tr>
                {view.columns.map((col, i) => (
                  <th
                    key={i}
                    scope="col"
                    className="px-3 py-2 font-medium text-muted-foreground"
                  >
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {view.rows.map((row, index) => {
                const selected = values[view.by] === row[0];

                return (
                  <tr
                    key={index}
                    aria-current={selected || undefined}
                    className={
                      selected
                        ? "bg-accent font-semibold text-accent-foreground"
                        : "border-t border-border"
                    }
                  >
                    {row.map((cell, i) => (
                      <td key={i} className="px-3 py-2">
                        {cell}
                        {i === 0 && selected ? " ✓" : null}
                        {i === 0 && original[view.by] === cell ? (
                          <span className="ml-2 text-xs font-normal">
                            Original
                          </span>
                        ) : null}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      );
    case "diagram": {
      const width = evaluate(view.width, values);
      const height = evaluate(view.height, values);

      if (width === null || height === null || width <= 0 || height <= 0)
        return <div>{view.label} · Enter positive dimensions</div>;
      const scale = Math.min(216 / width, 98 / height);

      const w = width * scale,
        h = height * scale;

      const caption =
        measure(width, view.unit) + " × " + measure(height, view.unit);

      return (
        <figure className="m-0 rounded-xl bg-muted/40 p-3 text-center">
          <svg
            viewBox="0 0 260 116"
            className="h-32 w-full"
            role="img"
            aria-label={view.label + " " + caption}
          >
            <rect
              x={130 - w / 2}
              y={58 - h / 2}
              width={w}
              height={h}
              rx={Math.min(3, w / 2, h / 2)}
              fill={view.fill ? String(values[view.fill]) : "currentColor"}
              fillOpacity={view.fill ? 1 : 0.14}
              stroke="currentColor"
              strokeOpacity={0.65}
            />
          </svg>
          <figcaption className="text-sm">
            {view.label} · {caption}
          </figcaption>
        </figure>
      );
    }

    case "metric":
    case "bars": {
      const before = evaluate(view.value, original),
        after = evaluate(view.value, values);

      const format = (n: number | null) =>
        n === null ? "Unavailable" : measure(n, view.unit);

      if (view.type === "metric")
        return (
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span>{view.label}</span>
            <span className="tabular-nums">
              {before !== after ? (
                <span className="mr-2 text-xs text-muted-foreground">
                  Original {format(before)}
                </span>
              ) : null}
              <strong>{format(after)}</strong>
            </span>
          </div>
        );
      const min = Math.min(0, before ?? 0, after ?? 0);
      const span = Math.max(0, before ?? 0, after ?? 0) - min || 1;

      return (
        <div className="space-y-2">
          <div className="font-medium">{view.label}</div>
          {[before, after].map((v, index) => (
            <div
              key={index}
              className="flex items-center gap-3 text-xs tabular-nums"
            >
              <span className="w-14">
                {index === 0 ? "Original" : "Preview"}
              </span>
              <div className="relative h-2 flex-1 overflow-hidden rounded-full bg-muted">
                {v !== null ? (
                  <div
                    className={
                      index === 0
                        ? "absolute h-full rounded-full bg-muted-foreground"
                        : "absolute h-full rounded-full bg-primary"
                    }
                    style={{
                      left: ((Math.min(0, v) - min) / span) * 100 + "%",
                      width: (Math.abs(v) / span) * 100 + "%",
                    }}
                  />
                ) : null}
              </div>
              <span>{format(v)}</span>
            </div>
          ))}
        </div>
      );
    }
  }
}
