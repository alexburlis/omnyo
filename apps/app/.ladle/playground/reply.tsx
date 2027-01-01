import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@omnyo/shared-ui/dialog";
import { INSET_FOCUS_RING_CLASS as focus } from "@omnyo/shared-ui/focus-ring";
import { useMediaQuery } from "@omnyo/shared-ui/hooks/use-media-query";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import codex from "../../../../plugins/provider-codex/icons/codex.svg?inline";
import type { Chat, FlowEvent, Setup } from "./inbox";
import "./reply.css";

type ReplyProps = {
  chat: Chat;
  scenario: string;
  update: (patch: Partial<Chat>) => void;
  dispatch: (event: FlowEvent) => void;
  editor?: RefObject<HTMLTextAreaElement | null>;
};

const taskNames = ["Fit the waveform", "Check narrow widths"];

const extendedTasks = [
  "Fit the waveform",
  "Check contrast",
  "Test a narrow display",
  "Pin the timer",
  "Check recording permissions",
  "Try high contrast",
  "Inspect the icon spacing",
  "Check keyboard navigation",
  "Show a paused recording",
  "Measure offsets",
  "Review alignment",
  "Verify that the timer and both recording controls still fit on a small phone in landscape",
];

const isPilot = (chat: Chat) => chat.id === 2 && !chat.attachments;

function Progress({
  label,
  icon,
  summary,
  mini,
  extra,
  detailLabel,
  children,
}: {
  label: string;
  icon: ReactNode;
  summary: string;
  mini: string;
  extra?: ReactNode;
  detailLabel?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const short = useMediaQuery("(max-height: 550px)");
  const dismiss = () => setOpen(false);

  const trigger = (
    <button
      type="button"
      className={focus}
      data-summary={label}
      aria-label={[label, summary, detailLabel].filter(Boolean).join(" · ")}
    >
      {icon}
      <span className="truncate op-main-status">{summary}</span>
      <span className="truncate op-mini-status">{mini}</span>
      {extra && <span className="op-metric">{extra}</span>}
    </button>
  );

  const detail = (
    <div className="op-progress-panel">
      <div className="op-tray-header">
        {icon}
        {label}
        <button
          type="button"
          className={focus}
          aria-label="Close details"
          onClick={dismiss}
        >
          <Icon name="X" />
        </button>
      </div>
      <div className="op-tray-body">{children(dismiss)}</div>
    </div>
  );

  if (short)
    return (
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>{trigger}</DialogTrigger>
        <DialogContent
          hideCloseButton
          aria-describedby={undefined}
          className="max-w-sm gap-0 p-0"
        >
          <DialogTitle className="sr-only">{label}</DialogTitle>
          {open ? detail : null}
        </DialogContent>
      </Dialog>
    );

  return (
    <Popover open={open} onOpenChange={setOpen} presentation="floating">
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        className="op-progress-pop p-0"
        aria-label={label}
        align={
          label === "Glance" ? "start" : label === "Goal" ? "center" : "end"
        }
        side="top"
        sideOffset={8}
      >
        {detail}
      </PopoverContent>
    </Popover>
  );
}

function Summaries({ chat, update, scenario, dispatch }: ReplyProps) {
  const working = chat.flow?.phase === "Working";
  const review = isPilot(chat) && scenario !== "no-progress";

  if (!working && !review) return null;

  const tasks =
    scenario === "long-tasks"
      ? extendedTasks
      : scenario === "empty-tasks"
        ? []
        : taskNames;

  const { checked, paused } = chat.progress ?? {
    checked: tasks.map((_, i) => i < tasks.length - 1),
    paused: false,
  };

  const count = checked.filter(Boolean).length;
  const next = tasks[checked.indexOf(false)] ?? "All tasks done";

  const status = working
    ? review
      ? "Checking the preview"
      : "Working"
    : "Ready for review";

  return (
    <div className="op-summaries" aria-label="Progress" role="group">
      {(working ||
        (chat.flow?.phase === "Results" &&
          !["one", "two"].includes(scenario))) && (
        <Progress
          label="Glance"
          icon={
            working ? (
              <span className="op-busy-ring" />
            ) : (
              <Icon name="ListView" />
            )
          }
          summary={status}
          mini={working ? "Working" : "Review"}
          detailLabel={working ? undefined : "12 checks passed"}
          extra={
            !working && (
              <>
                <Icon name="Check" className="text-emerald-400" />
                12 passed
              </>
            )
          }
        >
          {(close) => (
            <div className="op-detail-line">
              <div>
                <strong>{status}</strong>
                <p>
                  {working
                    ? "Sample run. Queue a follow-up or stop at any time."
                    : "12 checks passed across three window sizes."}
                </p>
              </div>
              <button
                type="button"
                className={focus}
                onClick={() => {
                  close();

                  if (working) dispatch("finish");
                  else
                    document
                      .querySelector("[data-recording-example]")
                      ?.scrollIntoView({ block: "center" });
                }}
              >
                <Icon name={working ? "Check" : "Maximize2"} />
                {working ? "Finish preview" : "View recording overlay"}
              </button>
            </div>
          )}
        </Progress>
      )}
      {review && scenario !== "one" && (
        <Progress
          label="Goal"
          icon={<Icon name={paused ? "Pause" : "Target"} />}
          summary={
            paused ? "Recording overlay paused" : "Polish the recording overlay"
          }
          mini={paused ? "Paused" : "Goal"}
          extra="12m 30s"
        >
          {() => (
            <div className="op-detail-line">
              <div>
                <strong>Polish the recording overlay</strong>
                <p>{paused ? "Paused" : "In progress"} · 12m 30s</p>
              </div>
              <button
                type="button"
                className={focus}
                onClick={() =>
                  update({ progress: { checked, paused: !paused } })
                }
              >
                <Icon name={paused ? "Play" : "Pause"} />
                {paused ? "Resume goal" : "Pause goal"}
              </button>
            </div>
          )}
        </Progress>
      )}
      {review && tasks.length > 0 && (
        <Progress
          label="To-dos"
          icon={<Icon name="ListTodo" />}
          summary={next}
          detailLabel={count + " of " + tasks.length + " complete"}
          mini=""
          extra={
            <>
              <svg
                width="16"
                height="16"
                viewBox="0 0 16 16"
                fill="none"
                strokeWidth="2"
                aria-hidden="true"
              >
                <circle
                  cx="8"
                  cy="8"
                  r="6"
                  stroke="currentColor"
                  opacity=".3"
                />
                <circle
                  cx="8"
                  cy="8"
                  r="6"
                  stroke="var(--op-success)"
                  pathLength="100"
                  strokeDasharray={(100 * count) / tasks.length + " 100"}
                  transform="rotate(-90 8 8)"
                />
              </svg>
              {count}/{tasks.length}
            </>
          }
        >
          {() =>
            tasks.map((task, index) => (
              <button
                type="button"
                className={"op-task " + focus}
                key={task}
                aria-pressed={checked[index]}
                onClick={() =>
                  update({
                    progress: {
                      paused,
                      checked: checked.map((done, i) =>
                        index === i ? !done : done,
                      ),
                    },
                  })
                }
              >
                <Icon name={checked[index] ? "CircleCheck" : "Circle"} />
                {task}
              </button>
            ))
          }
        </Progress>
      )}
    </div>
  );
}

type Choice = {
  label: string;
  active?: boolean;
  icon?: string;
  select?: () => void;
  options?: Choice[];
};

function ReplyTool({
  label,
  kind,
  choices,
  children,
  restore,
}: {
  label: string;
  kind: string;
  choices: Choice[];
  children: ReactNode;
  restore: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [sub, setSub] = useState<string>();
  const selected = choices.find((option) => option.label === sub);
  const returnToEditor = useRef(false);
  const panel = useRef<HTMLDivElement>(null);
  const returnToChoice = useRef<string | undefined>(undefined);

  function back() {
    returnToChoice.current = sub;
    setSub(undefined);
  }

  useLayoutEffect(() => {
    const menu = panel.current;

    if (!menu) return;

    if (sub) {
      const target =
        menu.querySelector<HTMLButtonElement>(
          "[data-choice][aria-pressed=true]",
        ) ??
        menu.querySelector<HTMLButtonElement>("[data-choice]") ??
        menu.querySelector("button");

      target?.focus({ preventScroll: true });
    } else if (returnToChoice.current) {
      const target = Array.from(
        menu.querySelectorAll<HTMLButtonElement>("[data-choice]"),
      ).find((button) => button.dataset.choice === returnToChoice.current);

      target?.focus();
      returnToChoice.current = undefined;
    }
  }, [sub]);

  return (
    <Popover
      open={open}
      presentation="floating"
      onOpenChange={(next) => {
        if (next) {
          setSub(undefined);
          returnToEditor.current = false;
        }

        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          data-tool={kind}
          className={focus}
        >
          {children}
        </button>
      </PopoverTrigger>
      <PopoverContent
        ref={panel}
        side="top"
        align={kind === "model" || kind === "add" ? "start" : "end"}
        aria-label={label}
        className="op-reply-options w-60 p-1.5"
        onEscapeKeyDown={(event) => {
          if (selected) {
            event.preventDefault();
            back();
          }
        }}
        onCloseAutoFocus={(event) => {
          if (returnToEditor.current) {
            event.preventDefault();
            // INVARIANT: A newly opened menu owns focus even if its predecessor just unmounted.
            const active = document.activeElement;

            if (
              active &&
              active.closest(
                '[role="dialog"], [role="menu"], [aria-expanded="true"]',
              )
            )
              return;
            restore();
          }
        }}
      >
        {selected && (
          <button type="button" className={focus} onClick={back}>
            <Icon name="ChevronLeft" />
            {selected.label}
          </button>
        )}
        {(selected?.options ?? choices).map(
          ({ label: option, active, icon, select, options }) =>
            select || options ? (
              <button
                type="button"
                data-choice={option}
                key={option}
                className={focus}
                aria-pressed={active}
                onClick={() => {
                  if (options) {
                    setSub(option);

                    return;
                  }

                  returnToEditor.current = true;
                  select?.();
                  setOpen(false);
                }}
              >
                {icon && <Icon name={icon} />}
                <span className="flex-1">{option}</span>
                {active && <Icon name="Check" />}
                {options && <Icon name="ChevronRight" />}
              </button>
            ) : (
              <p key={option}>{option}</p>
            ),
        )}
      </PopoverContent>
    </Popover>
  );
}

const defaults: Omit<Setup, "project"> = {
  machine: "Mac Pro",
  branch: "main",
  model: "6.3-Astra High",
  permissions: "Ask for approval",
  mode: "Chat",
  fast: true,
  files: [],
};

export function Reply(props: ReplyProps) {
  const { chat, update, dispatch } = props;
  const localEditor = useRef<HTMLTextAreaElement>(null);
  const editor = props.editor ?? localEditor;
  const queueView = useRef<HTMLDivElement>(null);
  const working = chat.flow?.phase === "Working";
  const setup = chat.setup ?? { ...defaults, project: chat.project };
  const { files, model, fast, machine, permissions, branch, mode } = setup;
  const queue = chat.queue ?? [];
  const draft = chat.draft;
  const focusEditor = () => editor.current?.focus({ preventScroll: true });

  const change = (patch: Partial<Setup>) =>
    update({ setup: { ...setup, ...patch } });

  useLayoutEffect(() => {
    const node = editor.current;

    if (!node) return;
    node.style.height = "0px";
    node.style.height = node.scrollHeight + "px";

    if (node.selectionEnd === node.value.length)
      node.scrollTop = node.scrollHeight;
  }, [editor, draft, chat.expanded, chat.id]);
  useLayoutEffect(() => {
    const list = queueView.current;

    if (list) list.scrollTop = list.scrollHeight;
  }, [queue.length, chat.id]);

  function insert(text: string) {
    const node = editor.current;

    if (!node) return;

    const left = draft.slice(0, node.selectionStart),
      right = draft.slice(node.selectionEnd);

    const before =
      left +
      (/\S$/.test(left) ? " " : "") +
      text +
      (/^\S/.test(right) ? " " : "");

    update({ draft: before + right });
    requestAnimationFrame(() => {
      if (editor.current === node)
        node.setSelectionRange(before.length, before.length);
    });
  }

  function submit() {
    if (!draft.trim()) return;

    if (working)
      update({
        draft: "",
        queue: [...queue, draft],
        expanded: false,
        setup: { ...setup, files: [] },
      });
    else dispatch({ send: draft });
    focusEditor();
  }

  function choices(
    key: "model" | "mode" | "machine" | "branch" | "permissions",
    labels: string[],
    icon: string,
  ): Choice[] {
    return labels.map((label) => ({
      label,
      active: setup[key] === label,
      icon,
      select: () => change({ [key]: label }),
    }));
  }

  const image = "recording-overlay.png";

  const attachment: Choice[] = [
    {
      label: "Attach sample image",
      active: files.includes(image),
      icon: "Paperclip",
      select: () => change({ files: [image] }),
    },
    {
      label: "Insert sample text",
      icon: "FileText",
      select: () => insert("Compare the recording overlay at 390px and 768px."),
    },
  ];

  const models = choices(
    "model",
    ["6.3-Astra High", "6.3-Astra Ultra", "6.3-Astra Medium"],
    "Bot",
  );

  const machines = choices(
    "machine",
    ["Mac Pro", "Shilu Macbook Pro"],
    "Laptop",
  );

  const workspaces = choices(
    "branch",
    ["main", "launcher/dock", "New worktree"],
    "GitBranch",
  );

  const access = choices(
    "permissions",
    ["Ask for approval", "Read only"],
    "ShieldCheck",
  );

  const voice = [
    { label: "The microphone stays off in this example." },
    {
      label: "Insert sample transcript",
      icon: "Mic",
      select: () =>
        insert("Try pausing the waveform when the microphone is muted."),
    },
  ];

  const usage = [{ label: "29% used in this sample chat." }];
  const toggleFast = () => change({ fast: !fast });

  const resize = () => {
    update({ expanded: !chat.expanded });
    focusEditor();
  };

  const resizeLabel = chat.expanded ? "Restore editor size" : "Expand editor";

  const tools: Choice[] = [
    { label: model, icon: "Bot", options: models },
    {
      label: mode + " mode",
      icon: "MessageSquare",
      options: choices("mode", ["Chat", "Plan"], "MessageSquare"),
    },
    { label: "Fast mode", icon: "Zap", active: fast, select: toggleFast },
    { label: machine, icon: "Laptop", options: machines },
    ...(branch
      ? [{ label: branch, icon: "GitBranch", options: workspaces }]
      : []),
    { label: permissions, icon: "ShieldCheck", options: access },
    { label: "Context · 29% used", icon: "Circle", options: usage },
    { label: "Voice input", icon: "Mic", options: voice },
    { label: resizeLabel, icon: "Maximize2", select: resize },
  ];

  function tool(
    kind: string,
    label: string,
    options: Choice[],
    children: ReactNode,
  ) {
    return (
      <ReplyTool
        kind={kind}
        label={label}
        choices={options}
        restore={focusEditor}
      >
        {children}
      </ReplyTool>
    );
  }

  return (
    <section
      className="op-reply"
      aria-label="Reply"
      data-expanded={!!chat.expanded}
    >
      <Summaries key={chat.id} {...props} />
      {queue.length > 0 && (
        <div
          ref={queueView}
          className="op-reply-queue"
          aria-label="Queued replies"
          role="group"
        >
          {queue.map((text, index) => (
            <div key={index}>
              <Icon name="ListEnd" />
              Queued<span className="min-w-0 flex-1 truncate">{text}</span>
              <button
                type="button"
                className={focus}
                aria-label="Remove queued message"
                onClick={() => {
                  update({ queue: queue.filter((_, i) => i !== index) });
                  focusEditor();
                }}
              >
                <Icon name="X" />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="op-reply-editor">
        {files.map((file) => (
          <button
            type="button"
            key={file}
            className={"op-file " + focus}
            aria-label="Remove sample image"
            onClick={() => {
              change({ files: files.filter((item) => item !== file) });
              focusEditor();
            }}
          >
            <Icon name="Images" />
            <span className="truncate">{file}</span>
            <Icon name="X" />
          </button>
        ))}
        <div className="op-draft">
          <textarea
            rows={2}
            ref={editor}
            spellCheck={false}
            aria-label="Ask a follow-up"
            placeholder={working ? "Queue a follow-up…" : "Ask a follow-up…"}
            value={draft}
            onChange={(event) => update({ draft: event.currentTarget.value })}
            onKeyDown={(event) => {
              if (
                event.key !== "Enter" ||
                event.shiftKey ||
                event.nativeEvent.isComposing ||
                event.nativeEvent.keyCode === 229
              )
                return;
              event.preventDefault();

              if (!event.repeat) submit();
            }}
          />
          <button
            type="button"
            className={focus}
            aria-label={resizeLabel}
            onClick={resize}
          >
            <Icon name={chat.expanded ? "Minimize2" : "Maximize2"} />
          </button>
        </div>
        <div
          role="group"
          aria-label="Reply controls"
          className="op-reply-tools"
          key={chat.id}
        >
          {tool("add", "Add context", attachment, <Icon name="Plus" />)}
          {tool(
            "model",
            "Model and effort · " + model,
            models,
            <>
              <img src={codex} width="17" height="17" alt="" />
              <span className="truncate">{model}</span>
              <span className="truncate op-abbr">
                {model.replace("6.3-", "")}
              </span>
              <Icon name="ChevronDown" />
            </>,
          )}
          <button
            type="button"
            className={focus}
            data-tool="speed"
            title="Fast mode"
            aria-label="Fast mode"
            aria-pressed={fast}
            onClick={() => {
              toggleFast();
              focusEditor();
            }}
          >
            <Icon name="Zap" />
          </button>
          {tool(
            "settings",
            "Composer settings",
            tools,
            <Icon name="SlidersHorizontal" />,
          )}
          <span className="flex-1" />
          {tool(
            "machine",
            machine,
            machines,
            <>
              <Icon name="Laptop" />
              <span className="truncate">{machine}</span>
              <Icon name="ChevronDown" />
            </>,
          )}
          {branch &&
            tool(
              "branch",
              branch,
              workspaces,
              <>
                <Icon name="GitBranch" />
                <span className="truncate">{branch}</span>
                <Icon name="ChevronDown" />
              </>,
            )}
          {tool(
            "permissions",
            "Permissions · " + permissions,
            access,
            <Icon name="ShieldCheck" />,
          )}
          {tool(
            "context",
            "Context · 29% used",
            usage,
            <i className="op-usage" />,
          )}
          {tool(
            "more",
            "More reply options",
            tools,
            <Icon name="MoreHorizontal" />,
          )}
          {tool("voice", "Voice input", voice, <Icon name="Mic" />)}
          <button
            type="button"
            className={"op-send " + focus}
            aria-label={working ? "Queue message in mockup" : "Send in mockup"}
            disabled={!draft.trim()}
            onClick={submit}
          >
            <Icon name={working ? "ListEnd" : "ArrowUp"} />
          </button>
          {working && (
            <button
              type="button"
              className={"op-send " + focus}
              aria-label="Stop simulated run"
              onClick={() => {
                dispatch("stop");
                requestAnimationFrame(() => {
                  const node = editor.current;

                  if (node) {
                    focusEditor();
                    node.setSelectionRange(
                      node.value.length,
                      node.value.length,
                    );
                    node.scrollTop = node.scrollHeight;
                  }
                });
              }}
            >
              <span />
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

function drawSunset(canvas: HTMLCanvasElement | null) {
  const ctx = canvas?.getContext("2d");

  if (!canvas || !ctx) return;
  const { width: w, height: h } = canvas;
  let seed = 184;

  const random = () =>
    (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;

  const sky = ctx.createLinearGradient(0, 0, 0, h * 0.84);
  ["#676eac", "#bea0c3", "#f69b87", "#ffc598", "#ffcd9c"].forEach(
    (color, index) => sky.addColorStop(index / 4, color),
  );
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);
  const glow = ctx.createRadialGradient(510, 290, 0, 510, 260, 725);
  ["#ffe9b8", "#ffce97b5", "#ffae8618", "#ffd99a00"].forEach((color, index) =>
    glow.addColorStop(index / 3, color),
  );
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#ffedc5";
  ctx.beginPath();
  ctx.arc(513, 259, 25, 0, 2 * Math.PI);
  ctx.fill();

  const layers: [number[], string, string, number][] = [
    [
      [
        234, 263, 246, 292, 275, 309, 246, 234, 273, 225, 172, 251, 195, 152,
        232, 140, 130,
      ],
      "#9c7095",
      "#ffc097",
      0,
    ],
    [
      [
        143, 195, 239, 297, 321, 312, 300, 267, 287, 278, 235, 241, 211, 137,
        123, 128, 64,
      ],
      "#645784",
      "#e9a29e",
      0,
    ],
    [
      [
        169, 226, 257, 312, 322, 350, 333, 318, 370, 332, 270, 275, 230, 182,
        156, 111, 102,
      ],
      "#434176",
      "#bf8397",
      5,
    ],
    [
      [
        242, 270, 314, 343, 389, 392, 387, 345, 316, 315, 321, 282, 260, 227,
        187, 154, 111,
      ],
      "#35376a",
      "#b37e95",
      5,
    ],
    [
      [307, 328, 388, 416, 436, 438, 427, 417, 357, 320, 319, 279, 211],
      "#2d2e57",
      "#63649a",
      10,
    ],
    [
      [267, 306, 330, 377, 414, 414, 448, 499, 500, 482, 439, 384, 344],
      "#262949",
      "#474577",
      16,
    ],
    [
      [383, 402, 435, 484, 541, 590, 570, 527, 464, 432, 398, 331, 265],
      "#15192f",
      "#2a2c51",
      25,
    ],
  ];

  for (const [heights, top, bottom, trees] of layers) {
    const ridge = ctx.createLinearGradient(0, Math.min(...heights), 0, h);
    ridge.addColorStop(0, top);
    ridge.addColorStop(1, bottom);
    ctx.fillStyle = ridge;
    ctx.beginPath();
    ctx.moveTo(0, h);
    let jitter = 0;

    for (let x = 0; x < w; x++) {
      const t = (x / w) * (heights.length - 1),
        index = Math.floor(t);

      jitter = jitter * 0.92 + (random() - 0.5) * 8;

      const y =
        heights[index] +
        (heights[index + 1] - heights[index]) * (t - index) +
        jitter;

      ctx.lineTo(x, y);

      if (trees && random() > 0.6) {
        ctx.lineTo(x + 1, y - trees * random());
        ctx.lineTo(x + 2, y);
      }
    }

    ctx.lineTo(w, h);
    ctx.fill();
  }

  const photo = ctx.getImageData(0, 0, w, h);

  for (let i = 0; i < photo.data.length; i += 4) {
    const noise = (random() + random() - 1) * 10;
    photo.data[i] += noise;
    photo.data[i + 1] += noise;
    photo.data[i + 2] += noise;
  }

  ctx.putImageData(photo, 0, 0);
}

const waveform = [
  4, 8, 13, 7, 5, 11, 18, 14, 9, 16, 24, 29, 18, 12, 16, 10, 5, 9, 15, 12, 5, 9,
  17, 25, 21, 10, 17, 14, 6, 9, 5, 3,
];

export function Recording({ chat }: { chat: Chat }) {
  const [paused, setPaused] = useState(false);
  const [finished, setFinished] = useState(false);

  if (!isPilot(chat)) return null;

  const landscape = (
    <div className="op-landscape">
      <canvas
        width={1920}
        height={560}
        ref={drawSunset}
        role="img"
        aria-label="Sunset over layered mountain ridges"
      />
      <div className="op-recording" data-paused={paused || finished}>
        {finished ? (
          <>
            <span role="status">No audio captured</span>
            <button
              type="button"
              className={focus}
              aria-label="Restart preview"
              onClick={() => {
                setFinished(false);
                setPaused(false);
              }}
            >
              <Icon name="Play" />
            </button>
          </>
        ) : (
          <>
            <i />
            <strong>0:18</strong>
            <span aria-hidden="true">
              {waveform.map((height, index) => (
                <i key={index} style={{ height: paused ? 3 : height }} />
              ))}
            </span>
            <button
              type="button"
              className={focus}
              aria-label={paused ? "Resume preview" : "Pause preview"}
              onClick={() => setPaused(!paused)}
            >
              <Icon name={paused ? "Play" : "Pause"} />
            </button>
            <button
              type="button"
              className={focus}
              aria-label="End recording preview"
              onClick={() => setFinished(true)}
            >
              <Icon name="Check" />
            </button>
          </>
        )}
      </div>
    </div>
  );

  return (
    <>
      <div data-recording-example="" data-timeline-row-id="recording">
        {landscape}
        <div className="op-caption">
          <Icon name="Mic" />
          <strong>Recording overlay</strong>
          <span>Desktop preview</span>
          <Dialog>
            <DialogTrigger asChild>
              <button
                type="button"
                className={focus}
                aria-label="Expand preview"
              >
                <Icon name="Maximize2" />
              </button>
            </DialogTrigger>
            <DialogContent
              aria-describedby={undefined}
              className="w-full max-w-5xl"
            >
              <DialogTitle>Recording overlay</DialogTitle>
              {landscape}
            </DialogContent>
          </Dialog>
        </div>
      </div>
      <div
        data-timeline-row-id="u-screen"
        className="ml-auto w-fit rounded-2xl bg-foreground/10 px-4 py-2.5 text-sm"
      >
        What happens on smaller screens?
      </div>
      <div data-timeline-row-id="a-screen" className="space-y-3">
        <details className="text-[13px] text-muted-foreground">
          <summary className="cursor-pointer">Checked 3 window sizes</summary>
          <p className="mt-1 border-l pl-3">
            Desktop · 1440 × 900
            <br />
            Compact · 1024 × 768
            <br />
            Narrow · 390 × 844
          </p>
        </details>
        <p>
          <strong>The waveform shrinks first.</strong> The timer and both
          buttons keep their size. At 390 px, the overlay still has 16 px of
          clearance on each side.
        </p>
        <p>You can pause the preview to see how the waveform settles.</p>
      </div>
    </>
  );
}
