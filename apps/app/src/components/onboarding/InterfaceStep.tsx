import { InterfacePreview } from "../InterfacePreview";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import type { InterfaceDetail } from "@/lib/interface-detail";
import { OnboardingLayout, type OnboardingStepChrome } from "./OnboardingViews";

const OPTIONS: readonly {
  id: InterfaceDetail;
  title: string;
  description: string;
}[] = [
  {
    id: "minimalist",
    title: "Minimalist",
    description: "Calm layout focused on the conversation and result.",
  },
  {
    id: "detailed",
    title: "Detailed",
    description: "Expanded sidebar, tool calls, diffs, and status details.",
  },
];

export function InterfaceStep({
  chrome,
  value,
  onChange,
  onBack,
  onContinue,
}: {
  chrome: OnboardingStepChrome;
  value: InterfaceDetail;
  onChange: (next: InterfaceDetail) => void;
  onBack?: () => void;
  onContinue: () => void;
}) {
  return (
    <OnboardingLayout
      {...chrome}
      step="interface"
      title="Choose your interface"
      description="Switch anytime from Settings or the Command Palette."
      primaryLabel="Continue"
      onPrimary={onContinue}
      onBack={onBack}
    >
      <div
        role="radiogroup"
        aria-label="Interface detail"
        className="grid grid-cols-1 gap-3 sm:grid-cols-2"
      >
        {OPTIONS.map((option) => {
          const selected = option.id === value;

          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => onChange(option.id)}
              className={cn(
                "flex flex-col gap-3 rounded-xl border p-3.5 text-left transition-colors duration-(--motion-duration-base) ease-(--motion-ease-snappy) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                selected
                  ? "border-foreground bg-card shadow-xs"
                  : "border-border bg-surface-recessed/40 hover:border-foreground/30 hover:bg-card",
              )}
            >
              <InterfacePreview
                detailed={option.id === "detailed"}
                finished={false}
              />
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-foreground">
                      {option.title}
                    </span>
                    {option.id === "minimalist" ? (
                      <span className="rounded-full bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-secondary-foreground">
                        Default
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {option.description}
                  </p>
                </div>
                <span
                  aria-hidden
                  className={cn(
                    "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors duration-(--motion-duration-base)",
                    selected
                      ? "border-foreground bg-foreground text-background"
                      : "border-input",
                  )}
                >
                  {selected ? (
                    <Icon name="Check" aria-hidden className="size-2.5" />
                  ) : null}
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </OnboardingLayout>
  );
}
