import { Button as OmnyoButton } from "@/components/ui/button";
import { CHROME_SECTION_LABEL_CLASS } from "@/components/ui/chrome-style-tokens";
import {
  COARSE_POINTER_ICON_SIZE_CLASS,
  COARSE_POINTER_ROW_HEIGHT_CLASS,
} from "@/components/ui/coarse-pointer-sizing";
import { Icon, type IconName } from "@/components/ui/icon";
import { PluginCompactIconMask } from "@/components/ui/plugin-icon";
import { Switch as OmnyoSwitch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  frameCompositionForWidth,
  frameHeightForWidth,
  INFO_PANEL_WIDTH,
  SIDEBAR_WIDTH,
  type FrameComposition,
} from "./responsive-layout";
import { Badge, Dot, Eyebrow, type Tone } from "./specimens";
import type { MOCK_VIEWS } from "./taxonomy";
import {
  MONO,
  R_BLOCK,
  R_BUBBLE,
  RADIUS_LG,
  SANS,
  v,
  type Mode,
} from "./tokens";

export type View = (typeof MOCK_VIEWS)[number]["id"];

const MOCK_PROVIDER_ICON_URL =
  "/api/v1/plugins/provider-claude-code/assets/icon";

const sidebarScope: CSSProperties = {
  position: "relative",
  inset: "auto",
  zIndex: "auto",
};

type RowState = "rest" | "hover" | "selected" | "split";

const MOCK_SIDEBAR_ROW_CLASS = cn(
  COARSE_POINTER_ROW_HEIGHT_CLASS,
  "w-full min-w-0 justify-start gap-2 overflow-hidden rounded-md px-2 text-sm font-normal text-sidebar-foreground ring-sidebar-ring hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2",
);

function MockSidebarPanel({
  children,
  side = "left",
  width = SIDEBAR_WIDTH,
  scoped = true,
  dataAttribute,
}: {
  children: ReactNode;
  side?: "left" | "right";
  width?: number;
  scoped?: boolean;
  dataAttribute?: string;
}) {
  return (
    <aside
      className={cn(
        scoped && "fixed",
        "bg-sidebar flex min-h-0 shrink-0 flex-col text-sidebar-foreground",
        side === "left"
          ? "border-r border-border-seam"
          : "border-l border-border-seam",
      )}
      data-tp-mock-sidebar={dataAttribute ?? side}
      style={{ ...sidebarScope, width, fontFamily: SANS }}
    >
      {children}
    </aside>
  );
}

function MockSidebarLabel({
  children,
  roomy = false,
}: {
  children: ReactNode;
  roomy?: boolean;
}) {
  return (
    <div
      className={cn(
        CHROME_SECTION_LABEL_CLASS,
        "pl-2",
        roomy ? "mt-3" : "mt-1",
      )}
    >
      {children}
    </div>
  );
}

function MockSidebarRow({
  label,
  state = "rest",
  dot,
  icon,
  interactive = false,
}: {
  label: string;
  state?: RowState;
  dot?: "unread" | "status";
  icon?: IconName;
  interactive?: boolean;
}) {
  const content = (
    <>
      {icon ? (
        <Icon
          name={icon}
          className={cn(
            COARSE_POINTER_ICON_SIZE_CLASS,
            "shrink-0 text-subtle-foreground",
          )}
        />
      ) : null}
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      {dot === "unread" ? (
        <Dot color={v("foreground")} size={5} />
      ) : dot === "status" ? (
        <Dot
          color={`color-mix(in oklab, ${v("muted-foreground")} 60%, transparent)`}
          size={5}
        />
      ) : null}
    </>
  );

  const className = cn(
    MOCK_SIDEBAR_ROW_CLASS,
    state === "hover" && "bg-sidebar-accent text-sidebar-accent-foreground",
    state === "selected" &&
      "omnyo-sidebar-selected-row bg-state-active text-sidebar-foreground",
    state === "split" && "omnyo-sidebar-open-in-split-row",
  );

  if (interactive) {
    return (
      <OmnyoButton
        type="button"
        size="sm"
        variant="ghost"
        aria-current={state === "selected" ? "page" : undefined}
        data-tp-sidebar-row=""
        data-tp-sidebar-state={state}
        className={className}
      >
        {content}
      </OmnyoButton>
    );
  }

  return (
    <OmnyoButton
      asChild
      size="sm"
      variant="ghost"
      className={cn(className, "pointer-events-none cursor-default")}
    >
      <div data-tp-sidebar-row="" data-tp-sidebar-state={state}>
        {content}
      </div>
    </OmnyoButton>
  );
}

function Sidebar({
  selected,
  split,
  hover,
  mobile = false,
}: {
  selected?: boolean;
  split?: boolean;
  hover?: boolean;
  mobile?: boolean;
}) {
  return (
    <MockSidebarPanel>
      <div className="flex min-h-0 flex-1 flex-col px-2 py-2">
        {mobile ? null : (
          <div className="flex h-8 items-center px-2 text-sm font-semibold">
            omnyo-plugins
          </div>
        )}
        <MockSidebarRow label="New chat" />
        <MockSidebarLabel>Today</MockSidebarLabel>
        <MockSidebarRow
          label="Endless theme family — blacklight"
          state={selected ? "selected" : "rest"}
          dot="unread"
        />
        <MockSidebarRow
          label="Specimen sheets + social grid"
          state={split ? "split" : "rest"}
          dot="status"
        />
        <MockSidebarRow
          label="theme-preview plugin"
          state={hover ? "hover" : "rest"}
        />
        <MockSidebarRow label="Crit: endless-color light foil" dot="unread" />
        <MockSidebarLabel roomy>Yesterday</MockSidebarLabel>
        <MockSidebarRow label="Fix pink split row (oklch mix)" dot="status" />
        <MockSidebarRow label="Hue census battery" />
      </div>
    </MockSidebarPanel>
  );
}

function Bubble({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        alignSelf: "flex-end",
        maxWidth: "70%",
        background: v("surface-recessed", "rgba(127,127,127,.05)"),
        boxShadow: `inset 0 0 0 1px ${v("border-seam", v("border"))}`,
        borderRadius: R_BUBBLE,
        padding: "10px 14px",
      }}
    >
      {children}
    </div>
  );
}

function InlineCode({ children }: { children: ReactNode }) {
  return (
    <code
      style={{
        fontFamily: MONO,
        fontSize: "0.92em",
        fontWeight: 600,
        background: v("surface-recessed"),
        padding: "1px 5px",
        borderRadius: 4,
      }}
    >
      {children}
    </code>
  );
}

function TimelineStep({
  time,
  file,
  label,
}: {
  time: string;
  file?: string;
  label?: string;
}) {
  return (
    <div
      style={{
        color: v("muted-foreground"),
        fontSize: 12.5,
        display: "flex",
        alignItems: "center",
        gap: 8,
      }}
    >
      <span
        style={{
          width: 1,
          height: 18,
          background: v("timeline-accent", v("border")),
        }}
      />
      {time} ·{" "}
      {file ? (
        <span
          style={{
            color: v("file-accent", v("muted-foreground")),
            fontFamily: MONO,
          }}
        >
          {file}
        </span>
      ) : (
        label
      )}
    </div>
  );
}

function CodeBlock() {
  const lines: ReadonlyArray<[string, "add" | "del" | undefined]> = [
    ["  .dark .fixed.bg-sidebar {", undefined],
    ["-   --sidebar: #1d1d1d;", "del"],
    ["+   --sidebar: #070707;", "add"],
    ["  }", undefined],
  ];

  return (
    <div
      style={{
        borderRadius: R_BLOCK,
        overflow: "hidden",
        boxShadow: `inset 0 0 0 1px ${v("border-seam", v("border"))}`,
        fontFamily: MONO,
        fontSize: 12,
        lineHeight: "19px",
        color: v("foreground"),
        padding: "8px 0",
      }}
    >
      <div
        style={{
          padding: "0 12px 6px",
          fontSize: 11,
          display: "flex",
          gap: 8,
          color: v("muted-foreground"),
        }}
      >
        <span style={{ color: v("file-accent", v("muted-foreground")) }}>
          themes/endless-color.css
        </span>
        <span>+2 −1</span>
      </div>
      {lines.map(([text, kind]) => (
        <div
          key={text}
          style={{
            padding: "0 12px",
            whiteSpace: "pre",
            background:
              kind === "add"
                ? `color-mix(in srgb, ${v("diff-added")} 18%, transparent)`
                : kind === "del"
                  ? `color-mix(in srgb, ${v("diff-removed")} 18%, transparent)`
                  : undefined,
          }}
        >
          {text}
        </div>
      ))}
    </div>
  );
}

function SendButton({ size }: { size: number }) {
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: "50%",
        background: v("muted"),
        color: v("muted-foreground"),
        display: "grid",
        placeItems: "center",
      }}
    >
      <Icon name="ArrowUp" className="size-4" />
    </div>
  );
}

function Composer({
  focused = false,
  mobile = false,
  empty = false,
}: {
  focused?: boolean;
  mobile?: boolean;
  empty?: boolean;
}) {
  return (
    <div
      className="omnyo-glass-panel"
      style={{
        borderRadius: R_BUBBLE,
        backgroundColor: v("material-raised", v("background", v("canvas"))),
        padding: "12px 12px 10px",
        display: "flex",
        flexDirection: "column",
        gap: 12,
        boxShadow: focused
          ? `inset 0 0 0 1px ${v("ring")}, 0 0 0 3px color-mix(in srgb, ${v("ring")} 25%, transparent)`
          : v("material-shadow-raised", `inset 0 0 0 1px ${v("border")}`),
      }}
    >
      <div
        className={mobile ? "text-base" : "text-sm"}
        style={{ color: v("muted-foreground"), minHeight: mobile ? 48 : 20 }}
      >
        {empty ? "Ask anything…" : "Ask for a follow-up."}
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <Icon name="Plus" className="size-4 shrink-0" />
        <PluginCompactIconMask
          url={MOCK_PROVIDER_ICON_URL}
          className="size-4"
        />
        <span
          className={mobile ? "text-sm" : "text-xs"}
          style={{ color: v("muted-foreground") }}
        >
          {mobile ? "Fable 5" : "claude-fable-5"}
        </span>
        <div style={{ flex: 1 }} />
        <Icon name="Mic" className="size-4 shrink-0" />
        <SendButton size={mobile ? 36 : 30} />
      </div>
    </div>
  );
}

const LAUNCHER_PROJECTS = ["omnyo", "glassy", "mailwerk", "sledge"] as const;

const LAUNCHER_FAVORITES = [
  { model: "Fable 5", picks: ["High", "Max"], current: "High" },
  { model: "Opus 5.5", picks: ["High"], current: null },
] as const;

function LauncherPanel({ focused = false }: { focused?: boolean }) {
  return (
    <div
      data-tp-new-chat-launcher=""
      className="omnyo-glass-panel"
      style={{
        width: "100%",
        maxWidth: 620,
        margin: "0 auto",
        borderRadius: R_BUBBLE,
        backgroundColor: v("material-raised", v("background", v("canvas"))),
        boxShadow: v(
          "material-shadow-raised",
          `inset 0 0 0 0.5px ${v("border")}`,
        ),
        padding: 8,
        display: "flex",
        flexDirection: "column",
      }}
    >
      <div
        style={{
          borderRadius: R_BUBBLE,
          padding: "12px 12px 10px",
          display: "flex",
          alignItems: "flex-start",
          gap: 10,
          boxShadow: focused
            ? `inset 0 0 0 1px ${v("ring")}, 0 0 0 3px color-mix(in srgb, ${v("ring")} 25%, transparent)`
            : "none",
        }}
      >
        <span
          style={{
            width: 20,
            height: 20,
            borderRadius: 6,
            flex: "none",
            background: v("file-accent", v("muted")),
          }}
        />
        <div
          className="text-sm"
          style={{ flex: 1, minHeight: 44, color: v("muted-foreground") }}
        >
          Ask anything…
        </div>
        <div
          style={{
            alignSelf: "flex-end",
            display: "flex",
            alignItems: "center",
            gap: 6,
          }}
        >
          <Icon name="Mic" className="size-4 shrink-0" />
          <SendButton size={30} />
        </div>
      </div>
      <div
        style={{
          display: "flex",
          justifyContent: "center",
          gap: 4,
          padding: "12px 14px 6px",
        }}
      >
        {LAUNCHER_PROJECTS.map((name, index) => (
          <div
            key={name}
            className="text-2xs"
            style={{
              width: "calc((100% - 1.25rem) / 6)",
              minWidth: 0,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 6,
              borderRadius: 12,
              padding: "8px 2px 6px",
              background: index === 0 ? v("state-active") : "transparent",
              color: index === 0 ? v("foreground") : v("muted-foreground"),
            }}
          >
            <span
              style={{
                width: 32,
                height: 32,
                borderRadius: 8,
                display: "grid",
                placeItems: "center",
                background: v("surface-recessed", v("muted")),
                color: v("foreground"),
                fontWeight: 600,
              }}
            >
              {name.slice(0, 1).toUpperCase()}
            </span>
            {name}
          </div>
        ))}
      </div>
      <div
        style={{
          display: "flex",
          justifyContent: "center",
          padding: "6px 14px 8px",
        }}
      >
        <div
          style={{
            position: "relative",
            display: "inline-flex",
            alignItems: "flex-end",
            padding: "0 4px",
          }}
        >
          <span
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              height: 36,
              borderRadius: 8,
              background: v("muted"),
            }}
          />
          {LAUNCHER_FAVORITES.map((group, groupIndex) => (
            <div
              key={group.model}
              style={{
                position: "relative",
                display: "flex",
                flexDirection: "column",
                marginLeft: groupIndex === 0 ? 0 : 8,
              }}
            >
              <span
                className="text-2xs"
                style={{
                  padding: "0 10px 2px",
                  fontWeight: 500,
                  color:
                    group.current === null
                      ? v("subtle-foreground")
                      : v("foreground"),
                }}
              >
                {group.model}
              </span>
              <div
                style={{
                  height: 36,
                  display: "flex",
                  alignItems: "center",
                  gap: 1,
                }}
              >
                {group.picks.map((pick) => (
                  <span
                    key={pick}
                    className="text-xs"
                    style={{
                      height: 28,
                      display: "grid",
                      placeItems: "center",
                      padding: "0 10px",
                      borderRadius: 6,
                      ...(pick === group.current
                        ? {
                            background: v("background"),
                            color: v("foreground"),
                            fontWeight: 500,
                            boxShadow: v(
                              "shadow-xs",
                              "0 1px 2px rgba(0,0,0,.08)",
                            ),
                          }
                        : { color: v("muted-foreground") }),
                    }}
                  >
                    {pick}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
      <div
        className="text-xs"
        style={{
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
          gap: 2,
          padding: "0 14px 12px",
          color: v("muted-foreground"),
        }}
      >
        {(
          [
            ["Laptop", "Mac Pro"],
            ["GitBranch", "main"],
            ["Plus", "New worktree"],
          ] as const
        ).map(([icon, label]) => (
          <span
            key={label}
            style={{
              height: 30,
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              padding: "0 10px",
              borderRadius: 8,
            }}
          >
            <Icon name={icon} className="size-3.5" />
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}

function VerificationCard() {
  const rows: ReadonlyArray<[string, string, Tone]> = [
    ["Theme tokens", "28 resolved", "success"],
    ["Base contrast", "AA passed", "success"],
    ["Reference sheet", "Updated", "secondary"],
  ];

  return (
    <div
      style={{
        borderRadius: R_BLOCK,
        background: v("surface-recessed", "rgba(127,127,127,.05)"),
        boxShadow: `inset 0 0 0 1px ${v("border-seam", v("border"))}`,
        padding: "10px 12px",
      }}
    >
      <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 6 }}>
        Verification summary
      </div>
      {rows.map(([label, value, tone]) => (
        <div
          key={label}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            minHeight: 25,
            borderTop: `1px solid ${v("border-hairline", v("border"))}`,
          }}
        >
          <span style={{ flex: 1, color: v("muted-foreground") }}>{label}</span>
          <Badge tone={tone}>{value}</Badge>
        </div>
      ))}
    </div>
  );
}

const TOC_MESSAGES = {
  agent: [
    "Three blacks were fragmenting the frame.",
    "Selection now reads rgba(47,180,255,.20).",
    "Tightened the raised surfaces and kept the seams neutral.",
  ],
  you: [
    "Make the blacklight variant feel like the reference.",
    "Match the selection blue to the glove.",
    "Keep the hierarchy calm.",
  ],
} as const;

function ThreadTocFixture() {
  const [tab, setTab] = useState<keyof typeof TOC_MESSAGES>("you");
  const [active, setActive] = useState(0);
  const messages = TOC_MESSAGES[tab];

  return (
    <aside
      data-tp-thread-toc=""
      aria-label="Thread table of contents"
      style={{
        position: "absolute",
        zIndex: 6,
        top: 54,
        right: 9,
        width: "min(250px, calc(100% - 34px))",
        display: "flex",
        alignItems: "flex-start",
        pointerEvents: "auto",
      }}
    >
      <div
        style={{
          minWidth: 0,
          flex: 1,
          borderRadius: RADIUS_LG,
          border: `1px solid ${v("border")}`,
          background: v("popover"),
          boxShadow: v("shadow-lg"),
          padding: 4,
        }}
      >
        <Tabs
          value={tab}
          onValueChange={(next) => {
            if (next !== "agent" && next !== "you") return;
            setTab(next);
            setActive(0);
          }}
        >
          <TabsList
            aria-label="Table of contents messages"
            className="h-7 w-full justify-start p-0.5"
          >
            {(
              [
                ["agent", "Agent"],
                ["you", "You"],
              ] as const
            ).map(([value, label]) => (
              <TabsTrigger
                key={value}
                value={value}
                className="h-6 flex-1 cursor-pointer px-2 text-xs"
              >
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent
            value={tab}
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 1,
              marginTop: 3,
            }}
          >
            {messages.map((message, index) => (
              <OmnyoButton
                key={message}
                variant="ghost"
                size="sm"
                aria-current={active === index ? "true" : undefined}
                className={cn(
                  "h-auto min-h-7 w-full cursor-pointer justify-start whitespace-normal px-2 py-1 text-left text-xs font-normal leading-snug",
                  active === index && "bg-state-hover text-foreground",
                )}
                onClick={() => setActive(index)}
              >
                <span
                  style={{
                    display: "-webkit-box",
                    WebkitBoxOrient: "vertical",
                    WebkitLineClamp: 2,
                    overflow: "hidden",
                  }}
                >
                  {message}
                </span>
              </OmnyoButton>
            ))}
          </TabsContent>
        </Tabs>
      </div>
      <div
        aria-hidden
        style={{
          width: 22,
          padding: "8px 0 0 6px",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 7,
        }}
      >
        {messages.map((_, index) => (
          <span
            key={index}
            style={{
              width: active === index ? 14 : 8,
              height: 3,
              borderRadius: 999,
              background:
                active === index
                  ? `color-mix(in oklab, ${v("foreground")} 70%, transparent)`
                  : `color-mix(in oklab, ${v("foreground")} 20%, transparent)`,
            }}
          />
        ))}
      </div>
    </aside>
  );
}

function Thread({
  title = "Endless theme family — blacklight pass",
  active = true,
  narrow = false,
  brief = false,
  empty = false,
  showToc = false,
  mobile = false,
  story = "blacklight",
}: {
  title?: string;
  active?: boolean;
  narrow?: boolean;
  brief?: boolean;
  empty?: boolean;
  showToc?: boolean;
  mobile?: boolean;
  story?: "blacklight" | "specimen";
}) {
  const pad = mobile ? 16 : narrow ? 20 : 30;
  const bodyOpacity = active ? undefined : 0.82;
  const canvasColor = v("canvas", v("background"));

  return (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        background: v("canvas", v("background")),
        color: v("foreground"),
        display: "flex",
        flexDirection: "column",
        fontFamily: SANS,
        position: "relative",
      }}
    >
      {empty ? (
        <div
          data-tp-new-thread=""
          style={{
            flex: 1,
            width: "100%",
            maxWidth: 760,
            margin: "0 auto",
            padding: `16vh ${pad}px 16px`,
          }}
        >
          <LauncherPanel focused={active} />
        </div>
      ) : (
        <>
          {mobile ? null : (
            <div
              style={{
                height: 48,
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: `0 ${pad}px`,
                flex: "none",
                position: "relative",
              }}
            >
              <span
                style={{
                  fontSize: 13.5,
                  fontWeight: 600,
                  overflow: "hidden",
                  whiteSpace: "nowrap",
                  textOverflow: "ellipsis",
                }}
              >
                {title}
              </span>
              <Badge tone="success">
                <Dot color={v("success")} size={6} /> Running
              </Badge>
              {narrow ? null : (
                <Badge tone="outline">omnyo/endless-theme-plugin</Badge>
              )}
            </div>
          )}
          {showToc ? <ThreadTocFixture /> : null}
          <div
            data-pane-inactive-content={active ? undefined : ""}
            style={{
              opacity: bodyOpacity,
              flex: 1,
              overflow: "hidden",
              position: "relative",
              padding: `0 ${pad}px`,
              display: "flex",
              flexDirection: "column",
              justifyContent: "flex-end",
            }}
          >
            <div
              aria-hidden
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                height: 28,
                zIndex: 1,
                pointerEvents: "none",
                background: `linear-gradient(to bottom, ${canvasColor}, color-mix(in oklab, ${canvasColor} 0%, transparent))`,
              }}
            />
            <div
              style={{
                flex: "none",
                display: "flex",
                flexDirection: "column",
                gap: 16,
                fontSize: 13.5,
                lineHeight: "21px",
                paddingTop: 22,
              }}
            >
              {story === "specimen" ? (
                <>
                  <Bubble>
                    lay the specimen sheet out as a grid — one tile per token
                    family, social crop last.
                  </Bubble>
                  <div>
                    Laid out six tiles: surfaces, ink, accents, status, lines,
                    type. Each sits on <InlineCode>--card</InlineCode> with a
                    seam border, so the sheet reads in both modes without
                    retinting.
                  </div>
                  <TimelineStep time="15:04" file="sheets/specimen-grid.css" />
                  <Bubble>
                    good — export the 1200×675 crop for the announcement.
                  </Bubble>
                </>
              ) : (
                <>
                  <Bubble>
                    make the blacklight variant feel like the reference — neon
                    orange seam, blue selection, calm UV canvas.
                  </Bubble>
                  <div>
                    Three blacks were fragmenting the frame. The base theme's{" "}
                    <InlineCode>.fixed.bg-sidebar</InlineCode> block was
                    overriding the variant's sidebar tokens, so it rendered{" "}
                    <span style={{ fontFamily: MONO, fontSize: "0.92em" }}>
                      #1d1d1d
                    </span>{" "}
                    instead of true black.
                  </div>
                  <CodeBlock />
                  {brief ? null : (
                    <>
                      <TimelineStep
                        time="14:02"
                        file="themes/endless-color.css"
                      />
                      <Bubble>
                        looks right — now match the selection blue to the glove.
                      </Bubble>
                      <div>
                        Done. Selection now reads{" "}
                        <span style={{ fontFamily: MONO, fontSize: "0.92em" }}>
                          rgba(47,180,255,.20)
                        </span>{" "}
                        over the canvas, and file paths pick up the glove's
                        steel blue —{" "}
                        <span
                          style={{
                            color: v("file-accent", v("muted-foreground")),
                            fontFamily: MONO,
                            fontSize: "0.92em",
                          }}
                        >
                          build-color.py
                        </span>{" "}
                        shows it inline.
                        <span
                          data-tp-selection="sample"
                          style={{
                            background: v(
                              "selection-color-default",
                              v("surface-selected"),
                            ),
                            color: v("foreground"),
                            borderRadius: 3,
                            padding: "0 3px",
                            WebkitBoxDecorationBreak: "clone",
                            boxDecorationBreak: "clone",
                          }}
                        >
                          {" "}
                          Selected text stays readable.
                        </span>
                      </div>
                      <TimelineStep time="14:18" label="checks completed" />
                      <VerificationCard />
                      <Bubble>
                        keep the hierarchy calm — orange should guide the eye,
                        not fill the room.
                      </Bubble>
                      <div>
                        Tightened the raised surfaces and kept the content seams
                        neutral. The sidebar edge is the only persistent orange
                        line; focus and selection stay blue, so the two signals
                        never compete.
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
          <div
            style={{
              padding: `12px ${pad}px 18px`,
              flex: "none",
              opacity: bodyOpacity,
            }}
          >
            <Composer focused={active} mobile={mobile} />
          </div>
        </>
      )}
    </div>
  );
}

function InfoPanel({ mobile = false }: { mobile?: boolean }) {
  const monoValue = (text: string) => (
    <span style={{ fontFamily: MONO, fontSize: 12 }}>{text}</span>
  );

  const infoRows: ReadonlyArray<[string, ReactNode]> = [
    ["Environment", "Worktree"],
    ["Directory", monoValue("~/Code/omnyo")],
    ["Branch", monoValue("omnyo/endless-theme")],
    ["Compare to", monoValue("main")],
    ["Status", <Badge tone="success">Clean</Badge>],
    ["Pull request", <Badge tone="merged">Merged #42</Badge>],
  ];

  return (
    <MockSidebarPanel
      side="right"
      width={INFO_PANEL_WIDTH}
      scoped={false}
      dataAttribute="right"
    >
      <div data-tp-thread-info="" className="flex min-h-0 flex-1 flex-col">
        {mobile ? null : (
          <div className="flex h-12 items-center gap-3 px-4 text-xs">
            {["Info", "Diff"].map((t, i) => (
              <span
                key={t}
                className={cn(
                  i === 0
                    ? "font-semibold text-foreground"
                    : "font-normal text-muted-foreground",
                )}
              >
                {t}
              </span>
            ))}
          </div>
        )}
        <div className="flex flex-col gap-3.5 px-4 py-3.5">
          <div>
            {infoRows.map(([k, val]) => (
              <div
                key={k}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 12,
                  fontSize: 12.5,
                  height: 28,
                }}
              >
                <span style={{ color: v("muted-foreground") }}>{k}</span>
                <span
                  style={{
                    color: v("foreground"),
                    textAlign: "right",
                    overflow: "hidden",
                    whiteSpace: "nowrap",
                    textOverflow: "ellipsis",
                  }}
                >
                  {val}
                </span>
              </div>
            ))}
          </div>
          <div>
            <Eyebrow style={{ marginBottom: 4 }}>Files</Eyebrow>
            {["themes/endless-color.css", "build-color.py"].map((f) => (
              <div
                key={f}
                style={{
                  height: 24,
                  fontSize: 12.5,
                  fontFamily: MONO,
                  color: v("file-accent", v("foreground")),
                  overflow: "hidden",
                  whiteSpace: "nowrap",
                  textOverflow: "ellipsis",
                }}
              >
                {f}
              </div>
            ))}
          </div>
          <div
            style={{
              borderRadius: R_BLOCK,
              background: v("surface-recessed-soft-solid", v("card")),
              boxShadow: `inset 0 0 0 1px ${v("border-hairline", v("border"))}`,
              padding: "10px 12px",
              fontSize: 12.5,
              color: v("readback-foreground", v("muted-foreground")),
              lineHeight: "18px",
            }}
          >
            Sidebar reads true black with the orange seam; blue selection at
            .20.
          </div>
        </div>
      </div>
    </MockSidebarPanel>
  );
}

function SettingsPage({
  narrow = false,
  themeName,
  mode,
}: {
  narrow?: boolean;
  themeName: string;
  mode: Mode;
}) {
  const control = (label: string, value: ReactNode) => (
    <OmnyoButton
      type="button"
      variant="outline"
      size="sm"
      aria-label={label}
      className={cn(
        "h-7 min-w-0 cursor-pointer justify-between border-border/60 bg-card px-2 text-xs",
        narrow ? "w-full" : "w-36",
      )}
    >
      <span
        style={{
          minWidth: 0,
          overflow: "hidden",
          whiteSpace: "nowrap",
          textOverflow: "ellipsis",
        }}
      >
        {value}
      </span>
      <Icon
        name="ChevronDown"
        className="size-3.5 shrink-0 text-muted-foreground"
      />
    </OmnyoButton>
  );

  const rows: ReadonlyArray<{
    label: string;
    description: string | null;
    child: ReactNode;
  }> = [
    {
      label: "Theme",
      description: null,
      child: control("Theme", mode === "light" ? "Light" : "Dark"),
    },
    {
      label: "Palette",
      description:
        "Palettes change Omnyo's colors, including syntax colors in diffs and file previews. Choose a built-in palette or create one from a prompt.",
      child: control("Palette", themeName),
    },
    {
      label: "Favicon color",
      description: "Tint browser tabs to tell instances apart.",
      child: control(
        "Favicon color",
        <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span
            aria-hidden
            style={{
              width: 12,
              height: 12,
              borderRadius: 3,
              background: v("foreground"),
            }}
          />
          Default
        </span>,
      ),
    },
    {
      label: "Fade inactive splits",
      description: "Fade out splits that do not have focus.",
      child: <OmnyoSwitch checked aria-label="Fade inactive splits" />,
    },
  ];

  return (
    <div
      data-tp-settings-content="appearance"
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        background: v("canvas", v("background")),
        color: v("foreground"),
        fontFamily: SANS,
        overflow: "auto",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 768,
          margin: "0 auto",
          padding: narrow ? "22px 16px" : "26px 28px",
          boxSizing: "border-box",
        }}
      >
        <section style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <h2
            style={{
              margin: 0,
              fontSize: 13,
              lineHeight: "20px",
              fontWeight: 600,
            }}
          >
            Appearance
          </h2>
          <div
            style={{
              borderRadius: RADIUS_LG,
              border: `1px solid ${v("border")}`,
              background: v("card"),
              padding: "14px 16px",
            }}
          >
            <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
              {rows.map(({ label, description, child }) => (
                <div
                  key={label}
                  style={{
                    display: "flex",
                    flexDirection: narrow ? "column" : "row",
                    alignItems: narrow
                      ? "stretch"
                      : description
                        ? "flex-start"
                        : "center",
                    justifyContent: "space-between",
                    gap: narrow ? 10 : 20,
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        fontSize: 13,
                        lineHeight: "20px",
                        color: v("foreground"),
                      }}
                    >
                      {label}
                    </div>
                    {description ? (
                      <div
                        style={{
                          marginTop: 2,
                          fontSize: 12,
                          lineHeight: "16px",
                          color: `color-mix(in oklab, ${v("subtle-foreground", v("muted-foreground"))} 75%, transparent)`,
                        }}
                      >
                        {description}
                      </div>
                    ) : null}
                  </div>
                  <div
                    style={{
                      flex: "none",
                      display: "flex",
                      justifyContent: narrow ? "stretch" : "flex-end",
                    }}
                  >
                    {child}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

const SETTINGS_NAV_ITEMS = [
  { icon: "Settings", label: "General" },
  { icon: "Bot", label: "Providers" },
  { icon: "Palette", label: "Appearance" },
  { icon: "SlidersHorizontal", label: "Keyboard" },
  { icon: "ChartColumn", label: "Usage limits" },
  { icon: "Folder", label: "Files" },
  { icon: "Laptop", label: "Machines" },
] as const;

function SettingsSidebarFixture() {
  return (
    <MockSidebarPanel dataAttribute="settings">
      <div
        data-tp-settings-sidebar=""
        className="flex min-h-0 flex-1 flex-col overflow-hidden px-2 py-2"
      >
        <div className="flex flex-col gap-0.5">
          {SETTINGS_NAV_ITEMS.map((item) => (
            <MockSidebarRow
              key={item.label}
              label={item.label}
              icon={item.icon}
              state={item.label === "Appearance" ? "selected" : "rest"}
              interactive
            />
          ))}
        </div>
      </div>
    </MockSidebarPanel>
  );
}

function SplitPaneFixture({
  focused,
  children,
}: {
  focused: boolean;
  children: ReactNode;
}) {
  return (
    <div
      data-tp-split-pane=""
      data-focused={focused ? "true" : "false"}
      style={{
        position: "relative",
        display: "flex",
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        overflow: "hidden",
      }}
    >
      <div
        data-pane-inactive-content={focused ? undefined : ""}
        style={{
          display: "flex",
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          opacity: focused ? 1 : 0.82,
        }}
      >
        {children}
      </div>
      <div
        data-pane-focus-scrim=""
        aria-hidden
        style={{
          pointerEvents: "none",
          position: "absolute",
          inset: 0,
          zIndex: 20,
          background: "transparent",
        }}
      />
    </div>
  );
}

function FrameView({
  view,
  composition,
  themeName,
  mode,
}: {
  view: View;
  composition: FrameComposition;
  themeName: string;
  mode: Mode;
}) {
  const { sidebar, infoPanel, splitColumns, narrow } = composition;

  switch (view) {
    case "thread":
      return (
        <>
          {sidebar ? <Sidebar selected /> : null}
          <Thread narrow={narrow} showToc={!narrow} />
          {infoPanel ? <InfoPanel /> : null}
        </>
      );
    case "new":
      return (
        <>
          {sidebar ? <Sidebar hover /> : null}
          <Thread empty narrow={narrow} />
        </>
      );
    case "split":
      return (
        <>
          {sidebar ? <Sidebar selected split /> : null}
          <div
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: 0,
              display: "flex",
              flexDirection: splitColumns ? "row" : "column",
            }}
          >
            <SplitPaneFixture focused>
              <Thread narrow brief={!splitColumns} />
            </SplitPaneFixture>
            <div
              style={{
                flex: "none",
                alignSelf: "stretch",
                width: splitColumns ? 1 : undefined,
                height: splitColumns ? undefined : 1,
                background: v(
                  "border-seam-vertical",
                  v("border-seam", v("border")),
                ),
              }}
            />
            <SplitPaneFixture focused={false}>
              <Thread
                title="Specimen sheets + social grid"
                active={false}
                narrow
                brief={!splitColumns}
                story="specimen"
              />
            </SplitPaneFixture>
          </div>
        </>
      );
    case "settings":
      return (
        <>
          {sidebar ? <SettingsSidebarFixture /> : null}
          <SettingsPage narrow={narrow} themeName={themeName} mode={mode} />
        </>
      );
  }
}

function MobileFrame({
  view,
  themeName,
  mode,
}: {
  view: View;
  themeName: string;
  mode: Mode;
}) {
  const [surface, setSurface] = useState<
    "conversation" | "navigation" | "panel"
  >("conversation");

  const title =
    view === "settings"
      ? "Settings"
      : view === "new"
        ? "New chat"
        : "Endless theme family";

  const navigation = surface === "navigation";
  const panel = surface === "panel";
  const headerButton = "size-9 shrink-0 p-0 [&_[data-icon-root]]:size-5";

  useEffect(() => setSurface("conversation"), [view]);

  return (
    <div
      data-tp-mobile-scene={surface}
      className="relative flex min-h-0 w-full flex-1 overflow-hidden bg-background"
    >
      {navigation ? (
        <div
          data-tp-mobile-navigation
          className="absolute inset-y-0 left-0 flex w-[76%] max-w-80 flex-col bg-sidebar [&>aside]:w-full!"
        >
          <div className="flex h-12 shrink-0 items-center justify-between px-3 text-sm text-sidebar-foreground">
            <span className="font-semibold">omnyo-plugins</span>
            <OmnyoButton
              variant="ghost"
              className={headerButton}
              aria-label="Close navigation preview"
              onClick={() => setSurface("conversation")}
            >
              <Icon name="PanelLeft" />
            </OmnyoButton>
          </div>
          {view === "settings" ? (
            <SettingsSidebarFixture />
          ) : (
            <Sidebar selected mobile />
          )}
        </div>
      ) : null}
      <div
        className="flex min-h-0 w-full shrink-0 flex-col bg-background"
        style={{
          transform: navigation
            ? "translateX(min(76%, 320px))"
            : panel
              ? "translateX(max(-76%, -320px))"
              : undefined,
        }}
      >
        <div className="flex h-12 shrink-0 items-center gap-1 border-b border-border-seam bg-surface-scrim px-2 text-sm">
          <OmnyoButton
            variant="ghost"
            className={headerButton}
            aria-label="Show navigation preview"
            onClick={() =>
              setSurface(navigation ? "conversation" : "navigation")
            }
          >
            <Icon name="PanelLeft" />
          </OmnyoButton>
          <span className="min-w-0 flex-1 truncate">{title}</span>
          <Icon name="MoreHorizontal" className="size-5 shrink-0" />
          <OmnyoButton
            variant="ghost"
            className={headerButton}
            aria-label="Show right panel preview"
            onClick={() => setSurface(panel ? "conversation" : "panel")}
          >
            <Icon name="PanelRight" />
          </OmnyoButton>
        </div>
        {view === "settings" ? (
          <SettingsPage narrow themeName={themeName} mode={mode} />
        ) : view === "new" ? (
          <div className="flex min-h-0 flex-1 flex-col justify-end gap-4 p-4">
            <div className="text-xs text-subtle-foreground">Recent threads</div>
            {[
              "Endless theme family",
              "Specimen sheets",
              "Release checklist",
            ].map((threadTitle) => (
              <div
                key={threadTitle}
                className="flex items-center gap-3 rounded-md py-2 text-sm"
              >
                <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border-seam bg-surface-raised">
                  <PluginCompactIconMask
                    url={MOCK_PROVIDER_ICON_URL}
                    className="size-4"
                  />
                </span>
                <span className="truncate">{threadTitle}</span>
              </div>
            ))}
            <Composer mobile empty />
          </div>
        ) : (
          <Thread narrow mobile />
        )}
        {navigation || panel ? (
          <button
            type="button"
            className="absolute inset-0 cursor-pointer bg-transparent"
            aria-label="Return to conversation preview"
            onClick={() => setSurface("conversation")}
          />
        ) : null}
      </div>
      {panel ? (
        <div
          data-tp-mobile-panel
          className="absolute inset-y-0 right-0 flex w-[76%] max-w-80 flex-col border-l border-border-seam bg-background"
        >
          <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border-seam px-2">
            <Icon name="Info" className="size-5" />
            <Icon name="FileDiff" className="size-5" />
            <span className="min-w-0 flex-1 truncate text-sm">Info</span>
            <OmnyoButton
              variant="ghost"
              className={headerButton}
              aria-label="Close right panel preview"
              onClick={() => setSurface("conversation")}
            >
              <Icon name="PanelRight" />
            </OmnyoButton>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto [&>aside]:w-full! [&>aside]:border-0 [&>aside]:bg-background">
            <InfoPanel mobile />
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function Frame({
  view,
  themeName,
  mode,
  mobile,
}: {
  view: View;
  themeName: string;
  mode: Mode;
  mobile: boolean;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = hostRef.current;

    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);

    return () => ro.disconnect();
  }, []);

  return (
    <div ref={hostRef} style={{ minWidth: 0 }}>
      {width > 0 ? (
        <div
          data-tp-frame=""
          style={{
            width: "100%",
            height: mobile
              ? Math.min(640, Math.max(500, Math.round(width * 1.65)))
              : frameHeightForWidth(width),
            display: "flex",
            overflow: "hidden",
            borderRadius: 12,
            position: "relative",
            boxSizing: "border-box",
            boxShadow: v("shadow-lg", "0 10px 30px rgba(0,0,0,.25)"),
            background: v("canvas", v("background")),
          }}
        >
          {mobile ? (
            <MobileFrame view={view} themeName={themeName} mode={mode} />
          ) : (
            <FrameView
              view={view}
              composition={frameCompositionForWidth(width)}
              themeName={themeName}
              mode={mode}
            />
          )}
        </div>
      ) : null}
    </div>
  );
}
