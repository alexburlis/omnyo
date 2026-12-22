import { useId } from "react";
import {
  DEFAULT_SERVICE_TIER,
  type ProviderOptionDescriptor,
  type ServiceTier,
} from "@omnyo/domain";
import { Icon } from "@omnyo/shared-ui/icon";
import { CONTROL_PRESS_TRANSITION } from "@omnyo/shared-ui/motion";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";

const GENERIC_SPEED_DESCRIPTION =
  "Asks the provider for its faster service tier, which usually costs more per request.";

export const MODEL_SPEED_BUTTON_CLASS_NAME = cn(
  "inline-flex size-8 shrink-0 items-center justify-center rounded-md text-subtle-foreground outline-none hover:bg-state-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
  CONTROL_PRESS_TRANSITION,
);

export interface ModelSpeed {
  options: readonly ProviderOptionDescriptor[];
  value: ServiceTier | undefined;
  onChange: (value: ServiceTier) => void;
}

const FAST_SERVICE_TIER = "fast";

export function speedDisplay({ options, value }: ModelSpeed) {
  const tiers = [
    ...options.filter((option) => option.id === FAST_SERVICE_TIER),
    ...options.filter((option) => option.id !== FAST_SERVICE_TIER),
  ];

  const index = tiers.findIndex((option) => option.id === value);

  return {
    shown: tiers[Math.max(index, 0)],
    active: index !== -1,
    next: tiers[index + 1],
  };
}

export function SpeedBolt({
  className,
  active = true,
}: {
  className: string;
  active?: boolean;
}) {
  const id = useId();

  return (
    <>
      {active && (
        <svg
          aria-hidden
          width="0"
          height="0"
          className="pointer-events-none absolute"
        >
          <defs>
            <linearGradient id={id} x1="30%" y1="0%" x2="70%" y2="100%">
              <stop offset="0%" stopColor="currentColor" />
              <stop
                offset="36%"
                stopColor="var(--glass-bolt-highlight, currentColor)"
              />
              <stop
                offset="46%"
                stopColor="var(--glass-bolt-tint, currentColor)"
              />
              <stop offset="82%" stopColor="currentColor" />
              <stop
                offset="100%"
                stopColor="var(--glass-bolt-highlight, currentColor)"
              />
            </linearGradient>
          </defs>
        </svg>
      )}
      <Icon
        name="Zap"
        aria-hidden
        className={cn("shrink-0", className)}
        style={active ? { fill: `url(#${id}) currentColor` } : undefined}
      />
    </>
  );
}

export function ModelSpeedIcon({
  tier,
  active,
}: {
  tier: ServiceTier;
  active: boolean;
}) {
  return (
    <span className="inline-flex shrink-0">
      <SpeedBolt className="size-4" active={active} />
      {tier === "ultrafast" && (
        <SpeedBolt className="-ms-1.5 size-4" active={active} />
      )}
    </span>
  );
}

export function ModelSpeedControl({
  speed,
  className,
}: {
  speed: ModelSpeed;
  className: string;
}) {
  const { shown, active, next } = speedDisplay(speed);

  if (shown === undefined) return null;

  const label = `${shown.label} mode`;

  const action = !active
    ? `Turn on ${label}`
    : next === undefined
      ? `Turn off ${label}`
      : `Switch to ${next.label} mode`;

  const description = shown.description ?? GENERIC_SPEED_DESCRIPTION;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-speed-tier={!active ? DEFAULT_SERVICE_TIER : shown.id}
          aria-label={`${label}, faster responses`}
          aria-pressed={active}
          aria-description={description}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => speed.onChange(next?.id ?? DEFAULT_SERVICE_TIER)}
          className={cn(
            "aria-pressed:text-foreground motion-safe:active:scale-95",
            className,
          )}
        >
          <ModelSpeedIcon tier={shown.id} active={active} />
        </button>
      </TooltipTrigger>
      <TooltipContent>
        <span className="block font-medium">{action}</span>
        <span className="block">{description}</span>
      </TooltipContent>
    </Tooltip>
  );
}
