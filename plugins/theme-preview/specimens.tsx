import { Badge as OmnyoBadge } from "@/components/ui/badge";
import {
  Button as OmnyoButton,
  type ButtonProps,
} from "@/components/ui/button";
import { Checkbox as OmnyoCheckbox } from "@/components/ui/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card";
import { Icon } from "@/components/ui/icon";
import { Input as OmnyoInput } from "@/components/ui/input";
import { DISCLOSURE_CHEVRON_TRANSITION } from "@/components/ui/motion";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Switch as OmnyoSwitch } from "@/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import {
  AREA_TITLES,
  COLOR_GROUPS,
  RADIUS_SPECIMENS,
  RHYTHM_SPECIMENS,
  SHADOW_SPECIMENS,
  TYPE_SPECIMENS,
} from "./taxonomy";
import {
  colorRatio,
  MONO,
  RADIUS_MD,
  SANS,
  space,
  TEXT_CATEGORY,
  TEXT_LABEL,
  TEXT_SECTION,
  TEXT_VALUE,
  v,
  type Computed,
} from "./tokens";

export type Tone =
  | "outline"
  | "primary"
  | "secondary"
  | "success"
  | "warning"
  | "destructive"
  | "merged";

const TONE_CLASSES: Record<Tone, string> = {
  outline: "border-border text-foreground",
  primary: "border-transparent bg-primary text-primary-foreground",
  secondary: "border-transparent bg-secondary text-secondary-foreground",
  success: "border-transparent bg-success/15 text-success-foreground",
  warning: "border-transparent bg-warning/15 text-warning-text",
  destructive: "border-transparent bg-destructive/15 text-destructive-text",
  merged: "border-transparent bg-pr-merged/15 text-pr-merged",
};

export function Dot({ color, size = 6 }: { color: string; size?: number }) {
  return (
    <span
      style={{
        display: "inline-block",
        width: size,
        height: size,
        borderRadius: 999,
        background: color,
        flex: "none",
      }}
    />
  );
}

export function Eyebrow({
  children,
  style,
}: {
  children: ReactNode;
  style?: CSSProperties;
}) {
  return (
    <div
      style={{
        fontFamily: MONO,
        fontSize: 10,
        letterSpacing: "0.08em",
        textTransform: "uppercase",
        color: v("muted-foreground"),
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function Badge({
  children,
  tone = "outline",
}: {
  children: ReactNode;
  tone?: Tone;
}) {
  return (
    <OmnyoBadge
      variant="outline"
      className={cn(
        "h-5 gap-1 whitespace-nowrap px-1.5 py-0 text-[11px] font-medium",
        TONE_CLASSES[tone],
      )}
    >
      {children}
    </OmnyoBadge>
  );
}

const SHEET_SPACE = {
  block: 6,
  inline: 10,
  control: 8,
  group: 16,
  section: 20,
} as const;

export function PreviewSection({
  area,
  collapsedByDefault = false,
  style,
  children,
}: {
  area: "overlays" | "components" | "stylesheet";
  collapsedByDefault?: boolean;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const open = expanded ?? !collapsedByDefault;

  return (
    <Collapsible open={open} onOpenChange={setExpanded} asChild>
      <section
        data-tp-area={area}
        aria-labelledby={`tp-${area}-heading`}
        style={style}
      >
        <h2
          id={`tp-${area}-heading`}
          data-tp-role="section"
          style={TEXT_SECTION}
        >
          <CollapsibleTrigger className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {AREA_TITLES[area]}
            <Icon
              name="ChevronRight"
              className={cn(
                "size-4 shrink-0 text-muted-foreground",
                DISCLOSURE_CHEVRON_TRANSITION,
                open && "rotate-90",
              )}
            />
          </CollapsibleTrigger>
        </h2>
        <CollapsibleContent
          forceMount
          hidden={!open}
          style={{ marginTop: space(3) }}
        >
          {children}
        </CollapsibleContent>
      </section>
    </Collapsible>
  );
}

function firstFamily(value: string | undefined): string {
  if (!value) return "";

  return (
    value
      .split(",")[0]
      ?.trim()
      .replace(/^["']|["']$/g, "") ?? ""
  );
}

function formatValue(value: string | undefined, suffix = ""): string {
  if (!value) return "—";
  const trimmed = value.trim();

  if (!/^-?(?:\d+|\d*\.\d+)$/.test(trimmed)) return trimmed;
  const number = Number.parseFloat(trimmed);

  return Number.isFinite(number)
    ? `${Number(number.toFixed(2))}${suffix}`
    : value;
}

function formatLineHeight(value: string | undefined): string {
  if (!value) return "—";

  const division = /^calc\(\s*([\d.]+)\s*\/\s*([\d.]+)\s*\)$/.exec(
    value.trim(),
  );

  if (!division) return formatValue(value);
  const numerator = Number.parseFloat(division[1]);
  const denominator = Number.parseFloat(division[2]);

  if (
    !Number.isFinite(numerator) ||
    !Number.isFinite(denominator) ||
    denominator === 0
  )
    return value;

  return `${Number((numerator / denominator).toFixed(2))}`;
}

function styleSegmentColumns(
  hasLeading: boolean,
  hasTrailing: boolean,
): string {
  return [
    ...(hasLeading ? ["24px"] : []),
    "minmax(72px, 1fr)",
    `minmax(58px, ${hasTrailing ? "0.72fr" : "1fr"})`,
    ...(hasTrailing ? ["minmax(92px, 0.95fr)"] : []),
  ].join(" ");
}

function StyleSegment({
  specimen,
  label,
  value,
  leading,
  reserveLeading = false,
  trailing,
  labelStyle,
}: {
  specimen: string;
  label: string;
  value: string;
  leading?: ReactNode;
  reserveLeading?: boolean;
  trailing?: ReactNode;
  labelStyle?: CSSProperties;
}) {
  const hasLeading = leading !== undefined || reserveLeading;

  return (
    <div
      data-tp-style-segment=""
      data-tp-specimen={specimen}
      style={{
        display: "grid",
        gridTemplateColumns: styleSegmentColumns(
          hasLeading,
          trailing !== undefined,
        ),
        gridColumn: "1 / -1",
        columnGap: SHEET_SPACE.control,
        alignItems: "center",
        minHeight: 32,
        minWidth: 0,
        boxSizing: "border-box",
        padding: `${SHEET_SPACE.block}px ${SHEET_SPACE.inline}px`,
        borderTop: `1px solid ${v("border-hairline", v("border"))}`,
      }}
    >
      {hasLeading ? (
        <span
          data-tp-role="preview"
          style={{
            width: 24,
            minWidth: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "flex-start",
          }}
        >
          {leading}
        </span>
      ) : null}
      <span
        data-tp-role="label"
        title={label}
        style={{
          ...TEXT_LABEL,
          ...labelStyle,
          minWidth: 0,
          overflow: "hidden",
          whiteSpace: "nowrap",
          textOverflow: "ellipsis",
        }}
      >
        {label}
      </span>
      <span
        data-tp-role="value"
        title={value || "—"}
        style={{
          ...TEXT_VALUE,
          minWidth: 0,
          textAlign: "right",
          overflow: "hidden",
          whiteSpace: "nowrap",
          textOverflow: "ellipsis",
        }}
      >
        {value || "—"}
      </span>
      {trailing !== undefined ? (
        <span
          data-tp-role="meta"
          style={{
            minWidth: 0,
            overflow: "hidden",
            whiteSpace: "nowrap",
            textOverflow: "ellipsis",
            textAlign: "right",
          }}
        >
          {trailing}
        </span>
      ) : null}
    </div>
  );
}

function ColorSegment({
  name,
  policy,
  computed,
}: {
  name: string;
  policy: string;
  computed: Computed;
}) {
  const color = computed[name];
  const hasContrast = policy !== "none";
  const ratio = hasContrast ? colorRatio(name, policy, computed) : null;

  const title = color?.sidebar
    ? `${color.value}\nSidebar override: ${color.sidebar}`
    : color?.value;

  const ratioLabel = ratio === null ? "—" : `${ratio.toFixed(2)}:1`;

  return (
    <StyleSegment
      specimen={`color:${name}`}
      label={name}
      value={color?.hex ?? "—"}
      labelStyle={{ ...TEXT_VALUE, color: v("foreground") }}
      leading={
        <span
          aria-label={`${name} swatch${color?.sidebar ? ", has a sidebar override" : ""}`}
          title={title}
          style={{
            width: 24,
            height: 16,
            borderRadius: 5,
            background: color?.value ? v(name) : "transparent",
            boxShadow: `inset 0 0 0 1px ${color?.sidebar ? v("warning") : v("border-hairline", v("border"))}`,
          }}
        />
      }
      trailing={
        hasContrast ? (
          <span
            data-tp-contrast-ratio=""
            aria-label={`${name} contrast ratio: ${ratioLabel}`}
            style={{ ...TEXT_VALUE, textAlign: "right", whiteSpace: "nowrap" }}
          >
            {ratioLabel}
          </span>
        ) : undefined
      }
    />
  );
}

function SystemBlock({
  id,
  title,
  trailingLabel,
  children,
}: {
  id: string;
  title: string;
  trailingLabel?: string;
  children: ReactNode;
}) {
  const hasTrailingLabel = trailingLabel !== undefined;

  return (
    <div
      data-tp-block={id}
      data-tp-grid=""
      style={{
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr)",
        gridAutoRows: "minmax(32px, auto)",
        alignItems: "center",
        alignContent: "start",
        minWidth: 0,
        overflow: "hidden",
        border: `1px solid ${v("border-hairline", v("border"))}`,
        borderRadius: RADIUS_MD,
        background: v("card"),
      }}
    >
      <h3
        data-tp-role="category"
        style={{
          ...TEXT_CATEGORY,
          gridColumn: "1 / -1",
          gridTemplateColumns: hasTrailingLabel
            ? styleSegmentColumns(true, true)
            : undefined,
          columnGap: hasTrailingLabel ? SHEET_SPACE.control : undefined,
          minHeight: 32,
          minWidth: 0,
          boxSizing: "border-box",
          display: hasTrailingLabel ? "grid" : "flex",
          alignItems: "center",
          padding: `${SHEET_SPACE.block}px ${SHEET_SPACE.inline}px`,
          background: v("surface-recessed-soft-solid", v("secondary")),
        }}
      >
        <span
          style={{
            gridColumn: hasTrailingLabel ? "1 / 4" : undefined,
            minWidth: 0,
          }}
        >
          {title}
        </span>
        {trailingLabel ? (
          <span
            data-tp-column="contrast"
            style={{
              gridColumn: "4",
              minWidth: 0,
              textAlign: "right",
              color: v("muted-foreground"),
              overflow: "hidden",
              whiteSpace: "nowrap",
              textOverflow: "ellipsis",
            }}
          >
            {trailingLabel}
          </span>
        ) : null}
      </h3>
      {children}
    </div>
  );
}

function ShadowSheet({ computed }: { computed: Computed }) {
  const managedShadowColor = computed["tp-shadow-color"];

  const shadowColor = managedShadowColor?.rgb
    ? managedShadowColor
    : computed["shadow-color"];

  const opacity = computed["tp-shadow-opacity-percent"]?.value
    ? `${formatValue(computed["tp-shadow-opacity-percent"]?.value)}%`
    : computed["shadow-opacity"]?.value
      ? `${Math.round(Number.parseFloat(computed["shadow-opacity"].value) * 100)}%`
      : "—";

  const values: Record<string, string> = {
    y: formatValue(computed["shadow-y"]?.value, "px"),
    blur: formatValue(computed["shadow-blur"]?.value, "px"),
    x: formatValue(computed["shadow-x"]?.value, "px"),
    spread: formatValue(computed["shadow-spread"]?.value, "px"),
    color: shadowColor?.hex ?? "—",
    opacity,
  };

  return (
    <SystemBlock id="shadow" title="Shadow">
      <div
        data-tp-shadow-preview=""
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(0, 1fr) 54px",
          gridColumn: "1 / -1",
          alignItems: "center",
          columnGap: SHEET_SPACE.control,
          minHeight: 40,
          boxSizing: "border-box",
          padding: `${SHEET_SPACE.block}px ${SHEET_SPACE.inline}px`,
          borderTop: `1px solid ${v("border-hairline", v("border"))}`,
        }}
      >
        <span style={TEXT_LABEL}>Live shadow</span>
        <span
          aria-hidden
          style={{
            width: 54,
            height: 26,
            borderRadius: RADIUS_MD,
            background: v("card"),
            boxShadow: v("shadow-md", v("shadow")),
          }}
        />
      </div>
      {SHADOW_SPECIMENS.map((specimen) => (
        <StyleSegment
          key={specimen.id}
          specimen={`shadow:${specimen.id}`}
          label={specimen.title}
          value={values[specimen.id] ?? "—"}
          reserveLeading
          leading={
            specimen.id === "color" ? (
              <span
                aria-hidden
                style={{
                  width: 24,
                  height: 16,
                  borderRadius: 5,
                  background: shadowColor?.rgb || "transparent",
                  boxShadow: `inset 0 0 0 1px ${v("border-hairline", v("border"))}`,
                }}
              />
            ) : undefined
          }
        />
      ))}
    </SystemBlock>
  );
}

export function StyleSheetSection({
  computed,
  radii,
}: {
  computed: Computed;
  radii: Record<string, string>;
}) {
  const renderColorGroups = (band: "palette" | "foundation") =>
    COLOR_GROUPS.filter((group) => group.band === band).map((group) => (
      <SystemBlock
        key={group.id}
        id={group.id}
        title={group.title}
        trailingLabel={group.contrast !== "none" ? "Contrast" : undefined}
      >
        {group.tokens.map((token) => (
          <ColorSegment
            key={token}
            name={token}
            policy={group.contrast}
            computed={computed}
          />
        ))}
      </SystemBlock>
    ));

  const typeValues: Record<string, string> = {
    "font-sans": firstFamily(computed["font-sans"]?.value),
    "font-mono": firstFamily(computed["font-mono"]?.value),
    "text-scale": computed["text-sm"]?.value ?? "—",
    "line-height": formatLineHeight(computed["text-sm--line-height"]?.value),
  };

  return (
    <div data-tp-style-readonly="">
      <div
        data-tp-style-colors=""
        style={{
          display: "grid",
          gridTemplateColumns:
            "repeat(auto-fit, minmax(min(100%, 292px), 1fr))",
          alignItems: "start",
          gap: SHEET_SPACE.group,
        }}
      >
        {renderColorGroups("palette")}
      </div>
      <div
        data-tp-style-systems=""
        style={{
          display: "grid",
          gridTemplateColumns:
            "repeat(auto-fit, minmax(min(100%, 210px), 1fr))",
          alignItems: "start",
          gap: SHEET_SPACE.group,
          marginTop: SHEET_SPACE.section,
        }}
      >
        {renderColorGroups("foundation")}
        <SystemBlock id="typography" title="Typography">
          {TYPE_SPECIMENS.map((specimen) => (
            <StyleSegment
              key={specimen.id}
              specimen={`type:${specimen.id}`}
              label={specimen.title}
              value={typeValues[specimen.id] ?? "—"}
              leading={
                <span
                  aria-hidden
                  style={{
                    fontFamily: specimen.id === "font-mono" ? MONO : SANS,
                    fontSize: 12.5,
                    color: v("foreground"),
                  }}
                >
                  Aa
                </span>
              }
            />
          ))}
        </SystemBlock>
        <SystemBlock id="rhythm" title="Rhythm">
          {RHYTHM_SPECIMENS.map((specimen) => (
            <StyleSegment
              key={specimen.id}
              specimen={`rhythm:${specimen.id}`}
              label={specimen.title}
              value={formatValue(
                computed[specimen.token]?.value,
                specimen.unit,
              )}
            />
          ))}
        </SystemBlock>
        <SystemBlock id="radius" title="Corner radius">
          {RADIUS_SPECIMENS.map((specimen) => (
            <StyleSegment
              key={specimen.id}
              specimen={`radius:${specimen.id}`}
              label={specimen.title}
              value={resolvedRadiusValue(radii[specimen.id])}
              leading={
                <span
                  aria-hidden
                  style={{
                    width: 18,
                    height: 18,
                    borderTopLeftRadius: specimen.source,
                    borderTop: `2px solid ${v("foreground")}`,
                    borderLeft: `2px solid ${v("foreground")}`,
                    opacity: 0.65,
                  }}
                />
              }
            />
          ))}
        </SystemBlock>
        <ShadowSheet computed={computed} />
      </div>
    </div>
  );
}

function resolvedRadiusValue(value: string | undefined): string {
  return value ? `${value}px` : "—";
}

const HOVER_OPEN_DELAY_MS = 300;

const HOVER_CLOSE_DELAY_MS = 150;

const TOOLTIP_DISMISS_DELAY_MS = 700;

const OVERLAY_TRIGGER_CLASS =
  "h-7 w-full cursor-pointer justify-center px-2 text-xs font-normal " +
  "hover:bg-accent hover:text-accent-foreground hover:border-ring/60 " +
  "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 " +
  "data-[state=open]:border-ring data-[state=open]:bg-accent data-[state=open]:text-accent-foreground";

function OverlayTriggerLabel({ children }: { children: ReactNode }) {
  return (
    <span
      style={{
        minWidth: 0,
        overflow: "hidden",
        whiteSpace: "nowrap",
        textOverflow: "ellipsis",
      }}
    >
      {children}
    </span>
  );
}

function useDelayedTooltip() {
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const clear = () => {
    if (timer.current !== undefined) {
      clearTimeout(timer.current);
      timer.current = undefined;
    }
  };

  useEffect(() => clear, []);

  return {
    open,
    show: () => {
      clear();
      setOpen(true);
    },
    hideSoon: () => {
      clear();
      timer.current = setTimeout(
        () => setOpen(false),
        TOOLTIP_DISMISS_DELAY_MS,
      );
    },
    hideNow: () => {
      clear();
      setOpen(false);
    },
    setOpen,
  };
}

export function OverlaySpecimens() {
  const tooltip = useDelayedTooltip();
  const [hoverCardOpen, setHoverCardOpen] = useState(false);

  const openClass = (open: boolean) =>
    cn(
      OVERLAY_TRIGGER_CLASS,
      open && "border-ring bg-accent text-accent-foreground",
    );

  return (
    <div
      data-tp-overlay-launchers=""
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(88px, 1fr))",
        gap: 4,
      }}
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <OmnyoButton
            variant="outline"
            size="sm"
            className={OVERLAY_TRIGGER_CLASS}
          >
            <OverlayTriggerLabel>Menu</OverlayTriggerLabel>
          </OmnyoButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuLabel>Thread</DropdownMenuLabel>
          <DropdownMenuItem>Rename…</DropdownMenuItem>
          <DropdownMenuItem>Open in split</DropdownMenuItem>
          <DropdownMenuItem>Copy link</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="text-destructive-text focus:text-destructive-text">
            Archive
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog>
        <DialogTrigger asChild>
          <OmnyoButton
            variant="outline"
            size="sm"
            className={OVERLAY_TRIGGER_CLASS}
          >
            <OverlayTriggerLabel>Dialog</OverlayTriggerLabel>
          </OmnyoButton>
        </DialogTrigger>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Archive thread?</DialogTitle>
            <DialogDescription>
              “Endless theme family — blacklight pass” moves to the archive. You
              can restore it from search at any time.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <OmnyoButton variant="outline" size="sm">
                Cancel
              </OmnyoButton>
            </DialogClose>
            <DialogClose asChild>
              <OmnyoButton size="sm">Archive</OmnyoButton>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Popover>
        <PopoverTrigger asChild>
          <OmnyoButton
            variant="outline"
            size="sm"
            className={OVERLAY_TRIGGER_CLASS}
          >
            <OverlayTriggerLabel>Popover</OverlayTriggerLabel>
          </OmnyoButton>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-56 p-1">
          <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
            On this page
          </div>
          {["Verification summary", "Selection blue", "Sidebar seam"].map(
            (item, index) => (
              <div
                key={item}
                className={cn(
                  "rounded-sm px-2 py-1 text-sm",
                  index === 0
                    ? "bg-accent text-accent-foreground"
                    : "text-foreground",
                )}
              >
                {item}
              </div>
            ),
          )}
        </PopoverContent>
      </Popover>
      <TooltipProvider delayDuration={HOVER_OPEN_DELAY_MS}>
        <Tooltip open={tooltip.open} onOpenChange={tooltip.setOpen}>
          <TooltipTrigger asChild>
            <OmnyoButton
              variant="outline"
              size="sm"
              data-tp-tooltip-trigger=""
              className={openClass(tooltip.open)}
              onMouseEnter={tooltip.show}
              onMouseLeave={tooltip.hideSoon}
              onFocus={tooltip.show}
              onBlur={tooltip.hideNow}
              onClick={(event) => {
                event.preventDefault();
                tooltip.show();
              }}
            >
              <OverlayTriggerLabel>Tooltip</OverlayTriggerLabel>
            </OmnyoButton>
          </TooltipTrigger>
          <TooltipContent
            data-tp-tooltip-content=""
            onMouseEnter={tooltip.show}
            onMouseLeave={tooltip.hideSoon}
          >
            Copy branch name
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <HoverCard
        open={hoverCardOpen}
        onOpenChange={setHoverCardOpen}
        openDelay={HOVER_OPEN_DELAY_MS}
        closeDelay={HOVER_CLOSE_DELAY_MS}
      >
        <HoverCardTrigger asChild>
          <OmnyoButton
            variant="outline"
            size="sm"
            data-tp-hovercard-trigger=""
            className={openClass(hoverCardOpen)}
            onClick={() => setHoverCardOpen((open) => !open)}
          >
            <OverlayTriggerLabel>Hover card</OverlayTriggerLabel>
          </OmnyoButton>
        </HoverCardTrigger>
        <HoverCardContent
          data-tp-hovercard-content=""
          align="start"
          sideOffset={6}
          collisionPadding={12}
          style={{ width: "max(var(--radix-hover-card-trigger-width), 15rem)" }}
          className="p-3"
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 600 }}>
              Endless theme family
            </span>
            <Badge tone="success">
              <Dot color={v("success")} size={6} /> Running
            </Badge>
          </div>
          <div
            style={{
              marginTop: 6,
              fontFamily: MONO,
              fontSize: 12,
              color: v("muted-foreground"),
            }}
          >
            omnyo/endless-theme
          </div>
          <div
            style={{
              marginTop: 6,
              fontSize: 12.5,
              lineHeight: "18px",
              color: v("muted-foreground"),
            }}
          >
            Sidebar reads true black with the orange seam; blue selection at
            .20.
          </div>
          <div style={{ display: "flex", gap: 6, marginTop: 10 }}>
            <OmnyoButton
              variant="outline"
              size="sm"
              className="h-7 flex-1 cursor-pointer px-2 text-xs"
            >
              Copy branch
            </OmnyoButton>
            <OmnyoButton
              size="sm"
              className="h-7 flex-1 cursor-pointer px-2 text-xs"
            >
              Open in split
            </OmnyoButton>
          </div>
        </HoverCardContent>
      </HoverCard>
      <OmnyoButton
        variant="outline"
        size="sm"
        className={OVERLAY_TRIGGER_CLASS}
        onClick={() =>
          toast.success("Reference sheet updated", {
            description: "themes/endless-color.css",
          })
        }
      >
        <OverlayTriggerLabel>Toast</OverlayTriggerLabel>
      </OmnyoButton>
    </div>
  );
}

const BUTTON_SPECIMENS: ReadonlyArray<{
  label: string;
  variant?: ButtonProps["variant"];
  disabled?: boolean;
}> = [
  { label: "Default" },
  { label: "Secondary", variant: "secondary" },
  { label: "Outline", variant: "outline" },
  { label: "Ghost", variant: "ghost" },
  { label: "Delete", variant: "destructive" },
  { label: "Disabled", variant: "outline", disabled: true },
];

const BADGE_SPECIMENS: ReadonlyArray<{
  label: string;
  tone: Tone;
  dotColor?: string;
}> = [
  { label: "Running", tone: "success", dotColor: v("success") },
  { label: "Attention", tone: "warning" },
  { label: "Failed", tone: "destructive" },
  { label: "Merged", tone: "merged" },
  { label: "branch", tone: "outline" },
];

export function ComponentsSection({ stacked = false }: { stacked?: boolean }) {
  const [search, setSearch] = useState("");
  const [notify, setNotify] = useState(true);
  const [compact, setCompact] = useState(false);
  const [checked, setChecked] = useState(true);
  const [agreed, setAgreed] = useState(false);

  const toggleLabelStyle: CSSProperties = {
    ...TEXT_LABEL,
    display: "flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    fontSize: 11.5,
    lineHeight: "16px",
  };

  const switches = [
    { label: "Notifications", checked: notify, onChange: setNotify },
    { label: "Compact rows", checked: compact, onChange: setCompact },
    { label: "Disabled", checked: true, disabled: true },
  ];

  const checkboxes = [
    { label: "Include drafts", checked, onChange: setChecked },
    { label: "Watch this branch", checked: agreed, onChange: setAgreed },
    { label: "Disabled", checked: true, disabled: true },
  ];

  return (
    <div
      data-tp-components=""
      style={{
        display: "grid",
        gridTemplateColumns: stacked
          ? "minmax(0, 1fr)"
          : "repeat(2, minmax(0, 1fr))",
        columnGap: 16,
        rowGap: 16,
        alignItems: "start",
      }}
    >
      <div
        data-tp-block="buttons"
        style={{ minWidth: 0, gridColumn: "1 / -1" }}
      >
        <h3
          data-tp-role="category"
          style={{ ...TEXT_CATEGORY, marginBottom: 8 }}
        >
          Buttons
        </h3>
        <div
          data-tp-button-grid=""
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
            gap: 6,
          }}
        >
          {BUTTON_SPECIMENS.map(({ label, variant, disabled }) => (
            <OmnyoButton
              key={label}
              size="sm"
              variant={variant}
              disabled={disabled}
              className={cn(
                "h-7 min-w-0 px-2 text-xs",
                !disabled && "cursor-pointer",
              )}
            >
              {label}
            </OmnyoButton>
          ))}
        </div>
      </div>
      <div data-tp-block="badges" style={{ minWidth: 0, gridColumn: "1 / -1" }}>
        <h3
          data-tp-role="category"
          style={{ ...TEXT_CATEGORY, marginBottom: 8 }}
        >
          Badges
        </h3>
        <div
          data-tp-badge-row=""
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 4,
            alignItems: "center",
          }}
        >
          {BADGE_SPECIMENS.map(({ label, tone, dotColor }) => (
            <Badge key={label} tone={tone}>
              {dotColor ? <Dot color={dotColor} size={6} /> : null}
              {label}
            </Badge>
          ))}
        </div>
      </div>
      <div data-tp-block="inputs" style={{ minWidth: 0, gridColumn: "1 / -1" }}>
        <h3
          data-tp-role="category"
          style={{ ...TEXT_CATEGORY, marginBottom: 8 }}
        >
          Inputs
        </h3>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <OmnyoInput
            className="h-7 px-2 text-xs"
            aria-label="Search threads"
            placeholder="Search threads…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <OmnyoInput
            className="h-7 px-2 text-xs"
            aria-label="Disabled input"
            value="Disabled"
            disabled
            readOnly
          />
        </div>
      </div>
      {(
        [
          ["switch", "Switch", switches],
          ["checkbox", "Checkbox", checkboxes],
        ] as const
      ).map(([blockId, title, items]) => (
        <div
          key={blockId}
          data-tp-block={blockId}
          style={{ minWidth: 0, paddingBlock: space(3) }}
        >
          <h3
            data-tp-role="category"
            style={{ ...TEXT_CATEGORY, marginBottom: 8 }}
          >
            {title}
          </h3>
          <div
            data-tp-toggle-controls=""
            style={{ display: "flex", flexDirection: "column", gap: 8 }}
          >
            {items.map((item) => (
              <label
                key={item.label}
                style={{
                  ...toggleLabelStyle,
                  cursor: item.disabled ? undefined : "pointer",
                  color: item.disabled
                    ? v("muted-foreground")
                    : toggleLabelStyle.color,
                }}
              >
                {blockId === "switch" ? (
                  <OmnyoSwitch
                    checked={item.checked}
                    disabled={item.disabled}
                    onCheckedChange={item.onChange}
                    className={item.disabled ? undefined : "cursor-pointer"}
                  />
                ) : (
                  <OmnyoCheckbox
                    checked={item.checked}
                    disabled={item.disabled}
                    onCheckedChange={
                      item.onChange
                        ? (next) => item.onChange?.(next === true)
                        : undefined
                    }
                    className={item.disabled ? undefined : "cursor-pointer"}
                  />
                )}{" "}
                {item.label}
              </label>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function StageRail() {
  return (
    <>
      <PreviewSection
        area="overlays"
        style={{ minWidth: 0, paddingBottom: space(4) }}
      >
        <OverlaySpecimens />
      </PreviewSection>
      <PreviewSection
        area="components"
        style={{
          minWidth: 0,
          paddingTop: space(4),
          borderTop: `1px solid ${v("border-seam", v("border"))}`,
        }}
      >
        <ComponentsSection />
      </PreviewSection>
    </>
  );
}
