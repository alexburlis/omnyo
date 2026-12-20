import { useId } from "react";
import { InterfaceOptions } from "./InterfaceOptions";
import { useAtomValue, useSetAtom } from "jotai";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  interfaceDetailAtom,
  pendingPresetAtom,
  customizedAtom,
  interfaceGroups,
  type InterfaceGroup,
} from "@/lib/interface-detail";

function InterfacePreview({ detailed }: { detailed: boolean }) {
  return (
    <svg
      viewBox="0 0 168 94"
      aria-hidden="true"
      className="w-full max-w-42 shrink-0 self-center drop-shadow-sm @min-[34rem]/detail:w-2/5"
      fill="none"
    >
      <rect
        x="2"
        y="2"
        width="164"
        height="90"
        rx="10"
        className="fill-muted stroke-border"
      />
      <g className="fill-muted-foreground">
        <circle cx="11" cy="11" r="1.6" />
        <circle cx="17" cy="11" r="1.6" />
        <circle cx="23" cy="11" r="1.6" />
      </g>
      <rect
        x="49"
        y="6"
        width="113"
        height="82"
        rx="7"
        className="fill-background stroke-border"
      />
      <rect
        x="7"
        y="42"
        width="38"
        height={detailed ? 17 : 10}
        rx="4"
        className="fill-foreground/10"
      />
      <rect
        x="104"
        y="23"
        width="49"
        height="11"
        rx="5"
        className="fill-secondary"
      />
      <g strokeLinecap="round" strokeWidth="2.5">
        <path
          d="M58 14h23 M11 47h21 M111 28.5h35"
          className="stroke-foreground/75"
        />
        <path
          d="M16 33h15 M11 65h21 M11 72h14 M66 41h24"
          className="stroke-muted-foreground"
        />
        <path d="M138 14h1m4 0h1m4 0h1" className="stroke-muted-foreground" />
        <path
          d={detailed ? "M58 62h68" : "M58 50h78 M58 57h56"}
          className="stroke-foreground/75"
        />
        {detailed ? (
          <>
            <path
              d="M11 23h10m6 0h1m6 0h1m6 0h1 M11 53h26 M66 48h33 M66 55h20 M104 48h8"
              className="stroke-muted-foreground"
            />
            <path d="M59 42v13" strokeWidth="1" className="stroke-border" />
            <path d="M96 41h8" className="stroke-success-foreground" />
            <path d="M109 41h4" className="stroke-destructive-text" />
          </>
        ) : (
          <path d="M11 23h18" className="stroke-muted-foreground" />
        )}
      </g>
      <circle cx="11" cy="33" r="2" className="fill-status-needs-you" />
      <circle cx="59" cy="41" r="2" className="fill-timeline-accent" />
      <rect
        x="56"
        y="70"
        width="99"
        height="13"
        rx="6"
        className="fill-muted stroke-border"
      />
      <path
        d="M62 76.5h4m-2-2v4 M71 76.5h14"
        className="stroke-muted-foreground"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      {detailed && (
        <path
          d="M91 76.5h9m11 0h10m5 0h3m5 0h3"
          strokeWidth="2.5"
          strokeLinecap="round"
          className="stroke-muted-foreground"
        />
      )}
      <circle cx="148" cy="76.5" r="4.3" className="fill-foreground" />
      <path
        d="M148 79v-5m-2 2 2-2 2 2"
        className="stroke-background"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function InterfaceDetailSetting() {
  const name = useId();
  const detail = useAtomValue(interfaceDetailAtom);
  const request = useSetAtom(pendingPresetAtom);
  const customized = useAtomValue(customizedAtom);

  return (
    <fieldset className="@container/detail min-w-0 w-full">
      <legend className="mb-3 text-sm font-medium">
        Interface preset{customized ? " · Customized" : ""}
      </legend>
      <div className="grid grid-cols-2 gap-2.5">
        {(["minimalist", "detailed"] as const).map((value) => {
          const detailed = value === "detailed";
          const title = detailed ? "Detailed" : "Minimalist";

          return (
            <label key={value} className="flex min-w-0 cursor-pointer">
              <input
                type="radio"
                className="peer sr-only"
                aria-label={title}
                aria-describedby={`${name}-${value}`}
                name={name}
                value={value}
                checked={detail === value}
                readOnly
                onClick={() => request(value)}
              />
              <span className="flex w-full flex-col gap-2 rounded-xl border border-border p-3 hover:bg-state-hover peer-checked:border-foreground peer-checked:bg-muted/40 peer-focus-visible:ring-2 peer-focus-visible:ring-ring @min-[34rem]/detail:flex-row @min-[34rem]/detail:items-center @min-[34rem]/detail:gap-3">
                <InterfacePreview detailed={detailed} />
                <span>
                  <span className="flex items-center gap-1.5 text-sm font-medium">
                    <Icon
                      name={detail === value ? "CircleCheck" : "Circle"}
                      aria-hidden
                      className="size-4 shrink-0"
                    />
                    {title}
                  </span>
                  <span
                    id={`${name}-${value}`}
                    className="mt-1 block text-xs text-muted-foreground"
                  >
                    {detailed
                      ? "Keep steps, timing and workspace details in view."
                      : "Focus on the chat. Open steps as needed."}
                  </span>
                </span>
              </span>
            </label>
          );
        })}
      </div>
      <details className="mt-3">
        <summary className="cursor-pointer text-sm font-medium">
          Customize interface
        </summary>
        {(Object.keys(interfaceGroups) as InterfaceGroup[]).map((group) => (
          <InterfaceOptions key={group} group={group} />
        ))}
      </details>
    </fieldset>
  );
}
