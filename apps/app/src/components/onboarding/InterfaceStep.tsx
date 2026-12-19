import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import type { InterfaceDetail } from "@/lib/interface-detail";
import { OnboardingLayout, type OnboardingStepChrome } from "./OnboardingViews";

function DetailMockup({ variant }: { variant: InterfaceDetail }) {
  const detailed = variant === "detailed";

  return (
    <div
      aria-hidden
      className="flex h-28 w-full overflow-hidden rounded-lg border border-border-hairline bg-background text-[9px] text-muted-foreground"
    >
      <div
        className={cn(
          "flex flex-col gap-1.5 border-r border-border-hairline bg-surface-recessed p-2",
          detailed ? "w-24" : "w-16",
        )}
      >
        <div className="h-2 w-10 rounded-sm bg-foreground/20" />
        <div className="h-1.5 w-full rounded-sm bg-border" />
        <div className="h-1.5 w-4/5 rounded-sm bg-border" />
        {detailed ? (
          <>
            <div className="mt-1 h-1.5 w-full rounded-sm bg-border/80" />
            <div className="h-1.5 w-3/4 rounded-sm bg-border/80" />
            <div className="h-1.5 w-5/6 rounded-sm bg-border/80" />
          </>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="h-2 w-20 rounded-sm bg-foreground/25" />
          {detailed ? (
            <div className="flex gap-1">
              <div className="h-2 w-7 rounded-sm bg-border" />
              <div className="h-2 w-7 rounded-sm bg-border" />
            </div>
          ) : null}
        </div>
        <div className="flex flex-col gap-1">
          <div className="h-1.5 w-4/5 rounded-sm bg-border" />
          <div className="h-1.5 w-2/3 rounded-sm bg-border/80" />
          {detailed ? (
            <div className="mt-1 rounded border border-border-hairline bg-surface-recessed/70 p-1.5">
              <div className="flex items-center gap-1.5">
                <span className="size-1.5 rounded-full bg-success-foreground/70" />
                <div className="h-1.5 w-14 rounded-sm bg-foreground/15" />
                <div className="ml-auto h-1.5 w-8 rounded-sm bg-border" />
              </div>
            </div>
          ) : null}
        </div>
        <div className="mt-auto flex items-center gap-1.5 rounded-md border border-border-hairline bg-card px-2 py-1.5">
          <div className="h-1.5 flex-1 rounded-sm bg-border/80" />
          {detailed ? (
            <>
              <div className="h-2.5 w-6 rounded-sm bg-border" />
              <div className="h-2.5 w-6 rounded-sm bg-border" />
            </>
          ) : null}
          <div className="size-2.5 rounded-full bg-foreground/30" />
        </div>
      </div>
    </div>
  );
}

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
              <DetailMockup variant={option.id} />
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
