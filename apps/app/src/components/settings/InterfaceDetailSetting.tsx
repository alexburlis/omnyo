import { InterfacePreview } from "../InterfacePreview";
import { useId, useState } from "react";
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

export function InterfaceDetailSetting() {
  const name = useId();
  const [finished, setFinished] = useState(false);
  const detail = useAtomValue(interfaceDetailAtom);
  const request = useSetAtom(pendingPresetAtom);
  const customized = useAtomValue(customizedAtom);

  return (
    <fieldset className="@container/detail min-w-0 w-full">
      <legend className="mb-3 text-sm font-medium">
        Interface preset{customized ? " · Customized" : ""}
      </legend>
      <div
        className="mb-2 flex gap-1 text-xs"
        role="group"
        aria-label="Preview state"
      >
        {["Running", "Finished"].map((item, index) => (
          <button
            type="button"
            className="rounded-md px-2 py-1 text-muted-foreground hover:bg-state-hover aria-pressed:bg-state-active aria-pressed:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            key={item}
            aria-pressed={finished === (index === 1)}
            onClick={() => setFinished(index === 1)}
          >
            {item}
          </button>
        ))}
      </div>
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
              <span className="flex w-full flex-col gap-2 rounded-xl border border-border p-3 hover:bg-state-hover peer-checked:border-foreground peer-checked:bg-muted/40 peer-focus-visible:ring-2 peer-focus-visible:ring-ring">
                <InterfacePreview detailed={detailed} finished={finished} />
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
                      : "See the latest update. Open Activity for all steps."}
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
