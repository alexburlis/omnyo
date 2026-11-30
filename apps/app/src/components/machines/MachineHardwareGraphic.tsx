import type { Host } from "@omnyo/domain";
import type { HostPlatform } from "@omnyo/host-daemon-contract";
import { cn } from "@omnyo/shared-ui/lib/utils";
import type { ReactNode } from "react";

export type MachineHardwareKind =
  | "laptop"
  | "mini"
  | "tower"
  | "server-box"
  | "sandbox";

const MINI_PATTERN = /\bmini\b|\bstudio\b/i;

const TOWER_PATTERN =
  /\b(3090|4090|5080|5090|gpu|tower|desktop|workstation|rig|pc)\b|mac\s*pro/i;

const SERVER_BOX_PATTERN = /\b(linux|server|vps|vm|box|rack|homelab|nas|pi)\b/i;

export function inferMachineHardwareKind(args: {
  name: string;
  platform: HostPlatform | null;
  type: Host["type"];
}): MachineHardwareKind {
  if (args.type === "ephemeral") return "sandbox";

  if (MINI_PATTERN.test(args.name)) return "mini";

  if (TOWER_PATTERN.test(args.name)) return "tower";

  if (
    SERVER_BOX_PATTERN.test(args.name) ||
    args.platform === "linux" ||
    args.platform === "wsl"
  ) {
    return "server-box";
  }

  return "laptop";
}

function LaptopGraphic({
  online,
  active,
}: {
  online: boolean;
  active: boolean;
}) {
  return (
    <svg
      viewBox="0 0 220 140"
      className="h-10 w-auto overflow-visible"
      aria-hidden="true"
    >
      <rect
        x="24"
        y="4"
        width="172"
        height="116"
        rx="9"
        className="fill-muted/50 stroke-foreground/45"
        strokeWidth="1.2"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
      <rect
        x="31"
        y="11"
        width="158"
        height="102"
        rx="3"
        className="fill-card stroke-border"
        strokeWidth="1.2"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
      <rect
        x="102"
        y="11"
        width="16"
        height="5"
        rx="2.5"
        className="fill-foreground/20"
      />
      <rect
        x="37"
        y="20"
        width="32"
        height="86"
        rx="2"
        className="fill-muted/55"
      />
      <rect
        x="42"
        y="28"
        width="18"
        height="3"
        rx="1.5"
        className="fill-foreground/20"
      />
      <rect
        x="42"
        y="37"
        width="22"
        height="4"
        rx="1.5"
        className={online ? "fill-foreground/45" : "fill-foreground/20"}
      />
      <rect
        x="42"
        y="46"
        width="16"
        height="3"
        rx="1.5"
        className="fill-foreground/15"
      />
      <rect
        x="77"
        y="24"
        width="72"
        height="5"
        rx="2"
        className="fill-foreground/20"
      />
      <rect
        x="77"
        y="36"
        width="96"
        height="4"
        rx="2"
        className="fill-foreground/12"
      />
      <rect
        x="77"
        y="46"
        width="82"
        height="4"
        rx="2"
        className="fill-foreground/12"
      />
      <rect
        x="77"
        y="58"
        width="54"
        height="6"
        rx="3"
        className={active ? "fill-success/65" : "fill-foreground/15"}
      />
      <path
        d="M4 120H216V125Q216 133 207 133H13Q4 133 4 125Z"
        className="fill-muted/65 stroke-foreground/45"
        strokeWidth="1.2"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
      <path
        d="M92 120V122Q92 124 94 124H126Q128 124 128 122V120"
        className="fill-none stroke-foreground/30"
        strokeWidth="1.2"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

function MiniGraphic({ online }: { online: boolean }) {
  return (
    <svg
      viewBox="0 0 200 88"
      className="h-10 w-auto overflow-visible"
      aria-hidden="true"
    >
      <path
        d="M32 7Q34 4 38 4H162Q166 4 168 7L186 36H14Z"
        className="fill-muted/75 stroke-foreground/45"
        strokeWidth="1.2"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
      <path
        d="M14 36H186V68Q186 76 178 76H22Q14 76 14 68Z"
        className="fill-muted/45 stroke-foreground/45"
        strokeWidth="1.2"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
      <path
        d="M46 76H154V79Q154 81 152 81H48Q46 81 46 79Z"
        className="fill-foreground/20"
      />
      <rect
        x="28"
        y="53"
        width="9"
        height="3.6"
        rx="1.8"
        className="fill-none stroke-foreground/35"
        strokeWidth="1.2"
        vectorEffect="non-scaling-stroke"
      />
      <rect
        x="41"
        y="53"
        width="9"
        height="3.6"
        rx="1.8"
        className="fill-none stroke-foreground/35"
        strokeWidth="1.2"
        vectorEffect="non-scaling-stroke"
      />
      <circle
        cx="56"
        cy="54.8"
        r="1.9"
        className="fill-none stroke-foreground/35"
        strokeWidth="1.2"
        vectorEffect="non-scaling-stroke"
      />
      <circle
        cx="166"
        cy="55"
        r="2.6"
        className={online ? "fill-success" : "fill-muted-foreground/35"}
      />
    </svg>
  );
}

function TowerGraphic({
  online,
  active,
}: {
  online: boolean;
  active: boolean;
}) {
  return (
    <svg
      viewBox="0 0 144 180"
      className="h-10 w-auto overflow-visible"
      aria-hidden="true"
    >
      <path
        d="M128 5L139 12V166L128 171Z"
        className="fill-muted/75 stroke-foreground/45"
        strokeWidth="1.2"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
      <rect
        x="4"
        y="4"
        width="125"
        height="167"
        rx="7"
        className="fill-muted/45 stroke-foreground/45"
        strokeWidth="1.2"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
      <rect
        x="12"
        y="12"
        width="109"
        height="151"
        rx="4"
        className="fill-card stroke-border"
        strokeWidth="1.2"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
      <rect
        x="19"
        y="19"
        width="80"
        height="94"
        rx="2"
        className="fill-none stroke-foreground/25"
        strokeWidth="1.2"
        vectorEffect="non-scaling-stroke"
      />
      <rect
        x="38"
        y="31"
        width="32"
        height="32"
        rx="5"
        className="fill-muted/60 stroke-foreground/40"
        strokeWidth="1.2"
        vectorEffect="non-scaling-stroke"
      />
      {[78, 83, 88, 93].map((x) => (
        <rect
          key={x}
          x={x}
          y="27"
          width="2.4"
          height="36"
          rx="1"
          className="fill-foreground/25"
        />
      ))}
      <rect
        x="16"
        y="77"
        width="101"
        height="29"
        rx="4"
        className={
          active
            ? "fill-success/15 stroke-success"
            : "fill-foreground/10 stroke-foreground/40"
        }
        strokeWidth="1.2"
        vectorEffect="non-scaling-stroke"
      />
      <circle
        cx="38"
        cy="91.5"
        r="8.5"
        className="fill-none stroke-foreground/30"
        strokeWidth="1.1"
        vectorEffect="non-scaling-stroke"
      />
      <circle
        cx="66.5"
        cy="91.5"
        r="8.5"
        className="fill-none stroke-foreground/30"
        strokeWidth="1.1"
        vectorEffect="non-scaling-stroke"
      />
      <circle
        cx="95"
        cy="91.5"
        r="8.5"
        className="fill-none stroke-foreground/30"
        strokeWidth="1.1"
        vectorEffect="non-scaling-stroke"
      />
      <rect
        x="12"
        y="125"
        width="109"
        height="38"
        rx="1"
        className="fill-muted/70 stroke-foreground/35"
        strokeWidth="1.2"
        vectorEffect="non-scaling-stroke"
      />
      <path
        d="M24 137H52M24 143H52M24 149H52"
        className="fill-none stroke-foreground/30"
        strokeWidth="1.2"
        vectorEffect="non-scaling-stroke"
      />
      <circle
        cx="109"
        cy="144"
        r="3"
        className={online ? "fill-success" : "fill-muted-foreground/35"}
      />
      <rect
        x="12"
        y="171"
        width="20"
        height="4"
        rx="2"
        className="fill-foreground/25"
      />
      <rect
        x="100"
        y="171"
        width="20"
        height="4"
        rx="2"
        className="fill-foreground/25"
      />
    </svg>
  );
}

function ServerBoxGraphic({
  online,
  active,
}: {
  online: boolean;
  active: boolean;
}) {
  return (
    <svg
      viewBox="0 0 200 96"
      className="h-10 w-auto overflow-visible"
      aria-hidden="true"
    >
      <path
        d="M26 8Q28 5 32 5H168Q172 5 174 8L188 26H12Z"
        className="fill-muted/75 stroke-foreground/45"
        strokeWidth="1.2"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
      <rect
        x="12"
        y="26"
        width="176"
        height="58"
        rx="6"
        className="fill-muted/45 stroke-foreground/45"
        strokeWidth="1.2"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
      <rect
        x="22"
        y="34"
        width="116"
        height="42"
        rx="3"
        className="fill-card stroke-border"
        strokeWidth="1.2"
        vectorEffect="non-scaling-stroke"
      />
      {[27, 54, 81, 108].map((x) => (
        <g key={x}>
          <rect
            x={x}
            y="38"
            width="23"
            height="34"
            rx="2"
            className="fill-none stroke-foreground/30"
            strokeWidth="1.2"
            vectorEffect="non-scaling-stroke"
          />
          <rect
            x={x + 4}
            y="64"
            width="15"
            height="3"
            rx="1.5"
            className="fill-foreground/25"
          />
        </g>
      ))}
      <path
        d="M152 58H176M152 64H176M152 70H176"
        className="fill-none stroke-foreground/30"
        strokeWidth="1.2"
        vectorEffect="non-scaling-stroke"
      />
      <circle
        cx="155"
        cy="42"
        r="2.6"
        className={online ? "fill-success" : "fill-muted-foreground/35"}
      />
      <circle
        cx="164"
        cy="42"
        r="2.6"
        className={active ? "fill-success/75" : "fill-foreground/20"}
      />
      <rect
        x="24"
        y="84"
        width="22"
        height="4"
        rx="2"
        className="fill-foreground/20"
      />
      <rect
        x="154"
        y="84"
        width="22"
        height="4"
        rx="2"
        className="fill-foreground/20"
      />
    </svg>
  );
}

function SandboxGraphic({ online }: { online: boolean }) {
  return (
    <svg
      viewBox="0 0 160 88"
      className="h-10 w-auto overflow-visible"
      aria-hidden="true"
    >
      <rect
        x="22"
        y="12"
        width="116"
        height="64"
        rx="10"
        strokeDasharray="4 3"
        className="fill-muted/35 stroke-foreground/35"
        strokeWidth="1.2"
        vectorEffect="non-scaling-stroke"
      />
      <rect
        x="34"
        y="22"
        width="92"
        height="44"
        rx="6"
        className="fill-card stroke-foreground/45"
        strokeWidth="1.2"
        vectorEffect="non-scaling-stroke"
      />
      <path
        d="M48 38h28M48 48h48"
        className="fill-none stroke-foreground/30"
        strokeWidth="1.4"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
      <circle
        cx="112"
        cy="34"
        r="3"
        className={online ? "fill-success" : "fill-muted-foreground/35"}
      />
    </svg>
  );
}

const HARDWARE_BY_KIND: Record<
  MachineHardwareKind,
  (props: { online: boolean; active: boolean }) => ReactNode
> = {
  laptop: LaptopGraphic,
  mini: MiniGraphic,
  tower: TowerGraphic,
  "server-box": ServerBoxGraphic,
  sandbox: SandboxGraphic,
};

function RowHardwareIcon({
  kind,
  online,
}: {
  kind: MachineHardwareKind;
  online: boolean;
}) {
  const toneClassName = online
    ? "text-muted-foreground"
    : "text-muted-foreground/45";

  return (
    <svg
      viewBox="0 0 20 20"
      className={cn("size-5 shrink-0 fill-none stroke-current", toneClassName)}
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {kind === "laptop" ? (
        <>
          <rect x="3.5" y="4" width="13" height="9" rx="1.5" />
          <path d="M2 15.5h16" />
        </>
      ) : kind === "mini" ? (
        <>
          <path d="M4.5 7.5h11l1.5 2.5H3Z" />
          <rect x="3" y="10" width="14" height="4.5" rx="1.5" />
          <path d="M5.5 12.25h2" />
        </>
      ) : kind === "tower" ? (
        <>
          <rect x="5" y="2.5" width="10" height="15" rx="1.8" />
          <path d="M8 6.5h4M8 10h4" />
          <circle cx="12" cy="14" r="0.6" className="fill-current" />
        </>
      ) : kind === "server-box" ? (
        <>
          <rect x="3" y="5" width="14" height="10" rx="1.8" />
          <path d="M6 8.5v3M9 8.5v3M13.5 11.5h1" />
        </>
      ) : (
        <rect
          x="3.5"
          y="4.5"
          width="13"
          height="11"
          rx="2"
          strokeDasharray="2.5 2"
        />
      )}
    </svg>
  );
}

export function MachineHardwareGraphic({
  kind,
  size = "card",
  online,
  active,
  isServer,
  className,
}: {
  kind: MachineHardwareKind;
  size?: "card" | "row";
  online: boolean;
  active?: boolean;
  isServer?: boolean;
  className?: string;
}) {
  const Graphic = HARDWARE_BY_KIND[kind];

  return (
    <div
      data-hardware-kind={kind}
      aria-hidden="true"
      className={cn(
        "relative flex items-center justify-center",
        size === "card" && !online && "text-muted-foreground/45",
        size === "card" && isServer && online && "text-foreground",
        className,
      )}
    >
      {size === "row" ? (
        <RowHardwareIcon kind={kind} online={online} />
      ) : (
        <Graphic online={online} active={Boolean(active)} />
      )}
    </div>
  );
}
