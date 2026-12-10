import "./desk.css";

import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowLeft01Icon from "@hugeicons/core-free-icons/ArrowLeft01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import ArrowUp02Icon from "@hugeicons/core-free-icons/ArrowUp02Icon";
import AttachmentIcon from "@hugeicons/core-free-icons/AttachmentIcon";
import Bookshelf01Icon from "@hugeicons/core-free-icons/Bookshelf01Icon";
import BrowserIcon from "@hugeicons/core-free-icons/BrowserIcon";
import BubbleChatIcon from "@hugeicons/core-free-icons/BubbleChatIcon";
import Bug01Icon from "@hugeicons/core-free-icons/Bug01Icon";
import ChartColumnIcon from "@hugeicons/core-free-icons/ChartColumnIcon";
import CheckListIcon from "@hugeicons/core-free-icons/CheckListIcon";
import ComputerTerminal01Icon from "@hugeicons/core-free-icons/ComputerTerminal01Icon";
import Copy01Icon from "@hugeicons/core-free-icons/Copy01Icon";
import Edit02Icon from "@hugeicons/core-free-icons/Edit02Icon";
import File01Icon from "@hugeicons/core-free-icons/File01Icon";
import Folder01Icon from "@hugeicons/core-free-icons/Folder01Icon";
import GitBranchIcon from "@hugeicons/core-free-icons/GitBranchIcon";
import GitPullRequestIcon from "@hugeicons/core-free-icons/GitPullRequestIcon";
import GridViewIcon from "@hugeicons/core-free-icons/GridViewIcon";
import InboxIcon from "@hugeicons/core-free-icons/InboxIcon";
import InformationCircleIcon from "@hugeicons/core-free-icons/InformationCircleIcon";
import KeyboardIcon from "@hugeicons/core-free-icons/KeyboardIcon";
import LaptopIcon from "@hugeicons/core-free-icons/LaptopIcon";
import Layers01Icon from "@hugeicons/core-free-icons/Layers01Icon";
import Layout2ColumnIcon from "@hugeicons/core-free-icons/Layout2ColumnIcon";
import ListViewIcon from "@hugeicons/core-free-icons/ListViewIcon";
import MessageAdd02Icon from "@hugeicons/core-free-icons/MessageAdd02Icon";
import Mic02Icon from "@hugeicons/core-free-icons/Mic02Icon";
import MoreHorizontalIcon from "@hugeicons/core-free-icons/MoreHorizontalIcon";
import Notification01Icon from "@hugeicons/core-free-icons/Notification01Icon";
import PackageReceiveIcon from "@hugeicons/core-free-icons/PackageReceiveIcon";
import PaintbrushIcon from "@hugeicons/core-free-icons/PaintbrushIcon";
import PinIcon from "@hugeicons/core-free-icons/PinIcon";
import Plug02Icon from "@hugeicons/core-free-icons/Plug02Icon";
import PlusSignIcon from "@hugeicons/core-free-icons/PlusSignIcon";
import PuzzleIcon from "@hugeicons/core-free-icons/PuzzleIcon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import RepeatIcon from "@hugeicons/core-free-icons/RepeatIcon";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import SecurityCheckIcon from "@hugeicons/core-free-icons/SecurityCheckIcon";
import SentIcon from "@hugeicons/core-free-icons/SentIcon";
import Settings01Icon from "@hugeicons/core-free-icons/Settings01Icon";
import SidebarLeftIcon from "@hugeicons/core-free-icons/SidebarLeftIcon";
import SidebarRightIcon from "@hugeicons/core-free-icons/SidebarRightIcon";
import SmartPhone01Icon from "@hugeicons/core-free-icons/SmartPhone01Icon";
import StarIcon from "@hugeicons/core-free-icons/StarIcon";
import Tick02Icon from "@hugeicons/core-free-icons/Tick02Icon";
import UserIcon from "@hugeicons/core-free-icons/UserIcon";
import UserMultiple02Icon from "@hugeicons/core-free-icons/UserMultiple02Icon";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import {
  type ComponentType,
  type CSSProperties,
  type ReactNode,
  memo,
  startTransition,
  useEffect,
  useRef,
  useState,
} from "react";

import { APPLE_LOGO } from "../landing/download";
import { HarnessGlyph } from "./harness-icons";

export type DeskScene = "import" | "answer" | "check" | "board";

const DESIGN_WIDTH = 1152;

const COMPACT_WIDTH = 540;

const PHONE_WIDTH = 390;

const COMPACT_BELOW = 520;

type Agent = "claude-code" | "codex";

type ProjectId = "hl" | "an";

const AGENT_NAMES: Record<Agent, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
};

const at = (seconds: number) => ({ "--d": `${seconds}s` }) as CSSProperties;

const I = memo(function I({
  icon,
  size = 16,
}: {
  icon: IconSvgElement;
  size?: number;
}) {
  return (
    <HugeiconsIcon
      icon={icon}
      size={size}
      strokeWidth={1.7}
      className="dk-i"
      aria-hidden
    />
  );
});

function AgentMark({ agent }: { agent: Agent }) {
  return (
    <span className={`dk-agent dk-agent--${agent}`}>
      <HarnessGlyph id={agent} />
    </span>
  );
}

function Swap({ from, to }: { from: ReactNode; to: ReactNode }) {
  return (
    <span className="dk-swap">
      <span className="dk-swap-a">{from}</span>
      <span className="dk-swap-b">{to}</span>
    </span>
  );
}

const MENUS = ["File", "Edit", "View", "Go", "Window", "Help"] as const;

const MenuBar = memo(function MenuBar() {
  return (
    <div className="desk-menubar">
      <span className="desk-menubar-side">
        <svg viewBox="0 0 24 24" className="desk-menubar-apple">
          <path d={APPLE_LOGO} fill="currentColor" />
        </svg>
        <b>Omnyo</b>
        {MENUS.map((menu) => (
          <span className="desk-menubar-menu" key={menu}>
            {menu}
          </span>
        ))}
      </span>
      <span className="desk-menubar-side">
        <svg viewBox="0 0 26 13" className="desk-menubar-battery">
          <rect
            x="0.6"
            y="0.6"
            width="21.8"
            height="11.8"
            rx="3.6"
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.45"
            strokeWidth="1.2"
          />
          <rect x="2.3" y="2.3" width="15.4" height="8.4" rx="2" />
          <path
            d="M24 4.6v3.8c.9-.3 1.5-1 1.5-1.9S24.9 4.9 24 4.6z"
            fillOpacity="0.5"
          />
        </svg>
        <svg viewBox="0 0 18 13" className="desk-menubar-wifi">
          <path d="M9 12.6 6.3 9.8a3.8 3.8 0 0 1 5.4 0zM3.8 7.3a7.4 7.4 0 0 1 10.4 0l-1.3 1.3a5.6 5.6 0 0 0-7.8 0zM1.3 4.8a10.9 10.9 0 0 1 15.4 0l-1.3 1.3a9.1 9.1 0 0 0-12.8 0z" />
        </svg>
        <svg viewBox="0 0 14 14" className="desk-menubar-search">
          <circle
            cx="5.8"
            cy="5.8"
            r="4.3"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <path
            d="m9.2 9.2 3.6 3.6"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
        <svg viewBox="0 0 16 13" className="desk-menubar-control">
          <rect x="0" y="0" width="16" height="5.6" rx="2.8" />
          <circle cx="12.9" cy="2.8" r="1.7" className="desk-menubar-knob" />
          <rect
            x="0.6"
            y="7.8"
            width="14.8"
            height="4.6"
            rx="2.3"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.2"
          />
          <circle cx="3.1" cy="10.1" r="1.7" />
        </svg>
        <span className="desk-menubar-clock">Mon 7 Dec&ensp;9:41</span>
      </span>
    </div>
  );
});

const HEADS: Record<
  "answer" | "check",
  { title: string; agent: Agent; glance: ReactNode }
> = {
  answer: {
    title: "Review: Add CSV export",
    agent: "codex",
    glance: (
      <Swap
        from={
          <>
            <i className="dk-dot dk-dot--attn" />
            Should the CSV export include voided invoices?
          </>
        }
        to={
          <>
            <i className="dk-spin" />
            Adding voided invoices to the export
          </>
        }
      />
    ),
  },
  check: {
    title: "Add CSV export",
    agent: "claude-code",
    glance: (
      <>
        <i className="dk-dot dk-dot--ok" />
        CSV export is in place; 32 tests pass
      </>
    ),
  },
};

function TopBar({ scene, run }: { scene: DeskScene; run: number }) {
  const head = scene === "answer" || scene === "check" ? HEADS[scene] : null;

  return (
    <header className="dk-top">
      <span className="dk-lights">
        <i />
        <i />
        <i />
      </span>
      <span className="dk-tb is-on">
        <I icon={SidebarLeftIcon} />
      </span>
      <span className="dk-tb is-dim">
        <I icon={ArrowLeft01Icon} />
      </span>
      <span className="dk-tb is-dim">
        <I icon={ArrowRight01Icon} />
      </span>
      {head ? (
        <>
          <p className="dk-title">
            <b>{head.title}</b>
            <span>
              harbor-ledger · Maya’s MacBook Pro ·{" "}
              <I icon={GitBranchIcon} size={11} /> main ·{" "}
              {AGENT_NAMES[head.agent]}
            </span>
          </p>
          <span className="dk-tb">
            <I icon={MoreHorizontalIcon} />
          </span>
          <p className="dk-glance" key={scene === "answer" ? run : "s"}>
            {head.glance}
          </p>
        </>
      ) : null}
      {scene === "board" ? (
        <p className="dk-crumb">
          <I icon={CheckListIcon} />
          <b>Tasks</b>
        </p>
      ) : null}
      <span className="dk-top-right">
        {head ? (
          <>
            <span className="dk-branch">
              <I icon={GitBranchIcon} size={13} />
              main
            </span>
            <span className="dk-tb">
              <I icon={LaptopIcon} />
            </span>
          </>
        ) : null}
        <span className={scene === "board" ? "dk-tb is-on" : "dk-tb"}>
          <I icon={SidebarRightIcon} />
        </span>
      </span>
    </header>
  );
}

const RAIL_PLUGINS: readonly { icon: IconSvgElement; id: string }[] = [
  { icon: GitPullRequestIcon, id: "github" },
  { icon: PackageReceiveIcon, id: "import" },
  { icon: CheckListIcon, id: "tasks" },
  { icon: ChartColumnIcon, id: "stats" },
  { icon: Bug01Icon, id: "sentry" },
  { icon: ComputerTerminal01Icon, id: "terminal" },
  { icon: RepeatIcon, id: "automations" },
  { icon: Bookshelf01Icon, id: "library" },
];

function Rail({ scene, run }: { scene: DeskScene; run: number }) {
  const inbox = scene === "answer" || scene === "check";

  return (
    <nav className="dk-rail">
      <span className={inbox ? "dk-rb is-on" : "dk-rb"}>
        <I icon={InboxIcon} size={17} />
        <b className="dk-badge">
          {scene === "answer" ? <Swap key={run} from="2" to="1" /> : "1"}
        </b>
      </span>
      <span className="dk-rb">
        <I icon={BubbleChatIcon} size={17} />
      </span>
      <span className="dk-rb">
        <I icon={GridViewIcon} size={17} />
      </span>
      <span className="dk-av dk-av--me">
        <I icon={UserIcon} size={17} />
      </span>
      <span className="dk-av dk-av--hl">
        hl
        <b className="dk-badge">
          {scene === "answer" ? <Swap key={run} from="2" to="1" /> : "1"}
        </b>
      </span>
      <span className="dk-av dk-av--an">an</span>
      <span className="dk-av dk-av--add">
        <I icon={PlusSignIcon} size={15} />
      </span>
      <span className="dk-rail-gap" />
      {RAIL_PLUGINS.map((plugin) => (
        <span
          className={
            plugin.id === "tasks" && scene === "board" ? "dk-rb is-on" : "dk-rb"
          }
          key={plugin.id}
        >
          <I icon={plugin.icon} size={17} />
        </span>
      ))}
      <span
        className={
          scene === "import" ? "dk-rb dk-rb--foot is-on" : "dk-rb dk-rb--foot"
        }
      >
        <I icon={Settings01Icon} size={17} />
      </span>
    </nav>
  );
}

function Foot({ scene, run }: { scene: DeskScene; run: number }) {
  return (
    <footer className="dk-foot">
      <span className="dk-tb">
        <I icon={ChartColumnIcon} />
      </span>
      <p className="dk-foot-pill">
        <i className="dk-dot dk-dot--attn" />
        {scene === "answer" ? (
          <Swap
            key={run}
            from={
              <>
                <b>2</b> need you
              </>
            }
            to={
              <>
                <b>1</b> needs you
              </>
            }
          />
        ) : (
          <>
            <b>1</b> needs you
          </>
        )}
      </p>
      <span className="dk-foot-right">
        <span className="dk-tb">
          <I icon={Bug01Icon} />
        </span>
        <span className="dk-tb">
          <I icon={MoreHorizontalIcon} />
        </span>
        <span className="dk-tb">
          <I icon={Notification01Icon} />
        </span>
      </span>
    </footer>
  );
}

function Composer({
  agent,
  working = false,
  delay,
}: {
  agent: Agent;
  working?: boolean;
  delay?: number;
}) {
  return (
    <div
      className={delay === undefined ? "dk-composer" : "dk-composer dk-in"}
      style={delay === undefined ? undefined : at(delay)}
    >
      <p className="dk-composer-input">Ask for a follow-up</p>
      <p className="dk-composer-bar">
        <I icon={PlusSignIcon} />
        <span className="dk-model">
          <AgentMark agent={agent} />
          {agent === "claude-code" ? "claude-opus-5-5" : "Codex"}
          <span className="dk-effort">Medium</span>
          <I icon={StarIcon} size={14} />
          <I icon={ArrowDown01Icon} size={13} />
        </span>
        <span className="dk-composer-right">
          <I icon={LaptopIcon} />
          <I icon={SecurityCheckIcon} />
          <I icon={Mic02Icon} />
          <span className={working ? "dk-send is-working" : "dk-send"}>
            {working ? <i /> : <I icon={ArrowUp02Icon} size={15} />}
          </span>
        </span>
      </p>
    </div>
  );
}

function ProjectChip({
  project,
  state,
}: {
  project: ProjectId;
  state: "attn" | "ok" | "run";
}) {
  return (
    <span className={`dk-proj dk-proj--${project}`}>
      {project === "hl" ? "h" : "a"}
      {state === "run" ? (
        <i className="dk-spin" />
      ) : (
        <i className={`dk-proj-state dk-proj-state--${state}`} />
      )}
    </span>
  );
}

const FINISHED: readonly {
  title: string;
  preview: string;
  project: ProjectId;
}[] = [
  {
    title: "Stop duplicate reminder emails",
    preview: "The reminder job now runs once per invoice",
    project: "hl",
  },
  {
    title: "Triage new issues",
    preview: "3 issues labelled, 1 duplicate closed",
    project: "hl",
  },
  {
    title: "Search notes by tag",
    preview: "Tag search sits behind the notes filter",
    project: "an",
  },
  {
    title: "Date parser tests",
    preview: "9 cases cover European date formats",
    project: "hl",
  },
  {
    title: "Speed up the invoice list query",
    preview: "The list loads in 180 ms, was 1.4 s",
    project: "hl",
  },
];

function Row({
  title,
  preview,
  project,
  state,
  on = false,
  age,
  className = "",
}: {
  title: string;
  preview?: string;
  project: ProjectId;
  state: "attn" | "ok" | "run";
  on?: boolean;
  age?: string;
  className?: string;
}) {
  return (
    <p className={`dk-row dk-row--${state} ${on ? "is-on" : ""} ${className}`}>
      <ProjectChip project={project} state={state} />
      <span className="dk-row-text">
        <b>{title}</b>
        {preview ? <span>{preview}</span> : null}
      </span>
      {age ? <span className="dk-row-age">{age}</span> : null}
    </p>
  );
}

function Section({ title, count }: { title: string; count: ReactNode }) {
  return (
    <p className="dk-section">
      <I icon={ArrowDown01Icon} size={13} />
      {title}
      <span>{count}</span>
    </p>
  );
}

/** The review chat leaves "Needs you" for "Running" the moment its question is answered. */
function Inbox({ open }: { open: "answer" | "check" }) {
  const live = open === "answer";

  return (
    <aside className="dk-side">
      <p className="dk-row dk-row--cmd">
        <I icon={MessageAdd02Icon} />
        New thread
      </p>
      <Section title="Needs you" count={live ? <Swap from="2" to="1" /> : 1} />
      <Row title="Fix invoice rounding" project="hl" state="attn" age="12m" />
      {live ? (
        <>
          <div className="dk-fold-slot">
            <div className="dk-fold">
              <Row
                title="Review: Add CSV export"
                project="hl"
                state="attn"
                age="1h"
                on
              />
            </div>
          </div>
          <div className="dk-shift-run">
            <Section title="Running" count={<Swap from="1" to="2" />} />
          </div>
          <div className="dk-unfold">
            <Row
              title="Review: Add CSV export"
              preview="Adding voided invoices to the export"
              project="hl"
              state="run"
              on
            />
          </div>
          <div className="dk-shift-tail">
            <Row
              title="Fix markdown preview flicker"
              preview="Tracing the re-render in the editor pane"
              project="an"
              state="run"
            />
            <Section title="Finished" count={FINISHED.length + 1} />
            <Row
              title="Add CSV export"
              preview="CSV export is in place; 32 tests pass"
              project="hl"
              state="ok"
            />
            {FINISHED.map((thread) => (
              <Row
                title={thread.title}
                preview={thread.preview}
                project={thread.project}
                state="ok"
                key={thread.title}
              />
            ))}
          </div>
        </>
      ) : (
        <>
          <Section title="Running" count={2} />
          <div>
            <Row
              title="Review: Add CSV export"
              preview="Adding voided invoices to the export"
              project="hl"
              state="run"
              on={false}
            />
          </div>
          <Row
            title="Fix markdown preview flicker"
            preview="Tracing the re-render in the editor pane"
            project="an"
            state="run"
          />
          <Section title="Finished" count={FINISHED.length + 1} />
          <Row
            title="Add CSV export"
            preview="CSV export is in place; 32 tests pass"
            project="hl"
            state="ok"
            on
          />
          {FINISHED.map((thread) => (
            <Row
              title={thread.title}
              preview={thread.preview}
              project={thread.project}
              state="ok"
              key={thread.title}
            />
          ))}
        </>
      )}
    </aside>
  );
}

const SETTINGS: readonly { icon: IconSvgElement; label: string }[] = [
  { icon: Settings01Icon, label: "General" },
  { icon: Plug02Icon, label: "Providers" },
  { icon: PaintbrushIcon, label: "Appearance" },
  { icon: KeyboardIcon, label: "Keyboard" },
  { icon: BrowserIcon, label: "Browser" },
  { icon: File01Icon, label: "Files" },
  { icon: Folder01Icon, label: "Projects" },
  { icon: LaptopIcon, label: "Machines" },
  { icon: SmartPhone01Icon, label: "Mobile" },
  { icon: UserMultiple02Icon, label: "Team" },
];

const PLUGINS: readonly { icon: IconSvgElement; label: string }[] = [
  { icon: RepeatIcon, label: "Automations" },
  { icon: GridViewIcon, label: "Canvas" },
  { icon: BubbleChatIcon, label: "Chat Import" },
  { icon: PuzzleIcon, label: "Claude Code Provider" },
  { icon: PuzzleIcon, label: "Codex Provider" },
  { icon: CheckListIcon, label: "Tasks" },
  { icon: BubbleChatIcon, label: "Team Chat" },
];

const IMPORT_CHATS: readonly {
  title: string;
  project: string;
  agent: Agent;
  age: string;
}[] = [
  {
    title: "Add a late-fee line to overdue invoices and cover it with tests.",
    project: "harbor-ledger",
    agent: "claude-code",
    age: "1 h ago",
  },
  {
    title: "Why does the PDF export cut off long client names?",
    project: "harbor-ledger",
    agent: "codex",
    age: "3 h ago",
  },
  {
    title: "Make the tag filter keep its selection after a reload.",
    project: "atlas-notes",
    agent: "claude-code",
    age: "5 h ago",
  },
  {
    title: "Write the migration for the new payment_reference column.",
    project: "harbor-ledger",
    agent: "codex",
    age: "9 h ago",
  },
  {
    title: "Profile the note list: scrolling stutters above 2,000 notes.",
    project: "atlas-notes",
    agent: "claude-code",
    age: "22 h ago",
  },
  {
    title: "Draft the changelog entry for the CSV export.",
    project: "harbor-ledger",
    agent: "claude-code",
    age: "yesterday",
  },
];

const IMPORT_FOUND_AT = 0.5;

const IMPORT_CLICK_AT = 2.6;

function Box() {
  return (
    <span className="dk-box">
      <I icon={Tick02Icon} size={12} />
    </span>
  );
}

const ImportScene = memo(function ImportScene() {
  return (
    <>
      <aside className="dk-side dk-side--nav">
        {SETTINGS.map((entry) => (
          <p className="dk-nav" key={entry.label}>
            <I icon={entry.icon} />
            {entry.label}
          </p>
        ))}
        <p className="dk-nav-label">Plugins</p>
        {PLUGINS.map((entry) => (
          <p
            className={
              entry.label === "Chat Import" ? "dk-nav is-on" : "dk-nav"
            }
            key={entry.label}
          >
            <I icon={entry.icon} />
            {entry.label}
          </p>
        ))}
      </aside>
      <main className="dk-main dk-page">
        <p className="dk-page-head">Settings</p>
        <div className="dk-import">
          <p className="dk-back">
            <I icon={ArrowLeft01Icon} size={14} />
            Plugin details
          </p>
          <div className="dk-import-title">
            <span className="dk-import-icon">
              <I icon={BubbleChatIcon} size={26} />
            </span>
            <p>
              <b>Chat Import</b>
              <span>
                Import recent Codex CLI and Claude Code chats so you can
                continue them in Omnyo.
              </span>
            </p>
            <span className="dk-switch" />
          </div>
          <p className="dk-field">
            Chats with messages in the last
            <span className="dk-input">2</span>
            days
            <span className="dk-scan">
              <i className="dk-spin" />
              Reading ~/.claude and ~/.codex
            </span>
          </p>
          <div className="dk-list">
            <p className="dk-list-row dk-list-row--head">
              <Box />
              <span className="dk-list-text">
                <b>{IMPORT_CHATS.length} chats found</b>
                <span>Claude Code 4 · Codex 2</span>
              </span>
              <span className="dk-list-count">6 selected</span>
            </p>
            {IMPORT_CHATS.map((chat, index) => (
              <p
                className="dk-list-row dk-in"
                style={at(IMPORT_FOUND_AT + index * 0.13)}
                key={chat.title}
              >
                <Box />
                <span className="dk-list-text">
                  <b>{chat.title}</b>
                  <span>
                    {chat.project} · <AgentMark agent={chat.agent} />
                    {AGENT_NAMES[chat.agent]} · {chat.age}
                  </span>
                </span>
                <span
                  className="dk-imported dk-pop"
                  style={at(IMPORT_CLICK_AT + 0.35 + index * 0.2)}
                >
                  <I icon={Tick02Icon} size={12} />
                  Imported
                </span>
              </p>
            ))}
          </div>
          <p className="dk-import-foot">
            <span className="dk-btn dk-btn--primary dk-press">
              <Swap
                from="Import 6 chats"
                to={
                  <>
                    <I icon={Tick02Icon} size={14} />6 chats imported
                  </>
                }
              />
            </span>
            <span>
              Each chat continues where you left off. Your CLI history is not
              changed.
            </span>
          </p>
        </div>
        <div className="dk-toast dk-in" style={at(IMPORT_CLICK_AT + 1.9)}>
          <span className="dk-toast-icon">
            <I icon={InboxIcon} />
          </span>
          <p>
            <b>6 chats are in your inbox</b>
            <span>Each one picks up where its terminal session stopped.</span>
          </p>
          <span className="dk-btn">Open inbox</span>
        </div>
      </main>
      <Cursor />
    </>
  );
});

const ANSWER_OPTIONS = [
  {
    text: "Include them with status Voided",
    why: "Matches what accountants expect at month end.",
    recommended: true,
  },
  {
    text: "Leave them out",
    why: "Matches the on-screen table.",
    recommended: false,
  },
] as const;

const ANSWER_SENT_AT = 3.9;

const AnswerScene = memo(function AnswerScene() {
  return (
    <>
      <Inbox open="answer" />
      <main className="dk-main dk-chat">
        <div className="dk-col">
          <div className="dk-scroll">
            <p className="dk-user">
              Review the CSV export change on this branch. Look for escaping
              bugs and anything that breaks large exports.
            </p>
            <p className="dk-worked">
              Worked for <b>1m 2s</b>
              <span>1h ago</span>
              <I icon={ArrowRight01Icon} size={12} />
            </p>
            <div className="dk-msg">
              <p>
                The change looks correct. Escaping goes through{" "}
                <code>toCsvRow</code>, and the route reuses the list filters.
              </p>
              <p>Two notes:</p>
              <ol>
                <li>
                  Exports load every matching invoice into memory. Fine for
                  today’s sizes; stream if a client passes 50k invoices.
                </li>
                <li>
                  Voided invoices are filtered out because the route reuses the
                  table query. I need a decision on that before I approve.
                </li>
              </ol>
            </div>
            <p className="dk-user dk-in" style={at(ANSWER_SENT_AT)}>
              Include them with status Voided
            </p>
            <div className="dk-msg dk-in" style={at(ANSWER_SENT_AT + 0.7)}>
              <p>
                Understood. I’ll add voided invoices with a <code>Status</code>{" "}
                column and rerun the tests.
              </p>
            </div>
            <p className="dk-tool dk-in" style={at(ANSWER_SENT_AT + 1.3)}>
              <I icon={Edit02Icon} size={15} />
              <span>
                Editing <code>invoices-csv.ts</code>
              </span>
              <i className="dk-spin" />
            </p>
          </div>
        </div>
        <div className="dk-dock">
          <Composer agent="codex" working delay={ANSWER_SENT_AT} />
          <div className="dk-ask">
            <p className="dk-ask-head">
              <i className="dk-dot dk-dot--attn" />
              <b>Needs your answer</b>
              <span className="dk-ask-pill">1 required</span>
              <span className="dk-ask-count">1 of 1</span>
            </p>
            <div className="dk-ask-body">
              <p className="dk-ask-q">
                Should the CSV export include voided invoices?
              </p>
              <p className="dk-ask-why">
                The invoice table hides voided invoices by default, but
                accountants usually expect them in exports.
              </p>
              {ANSWER_OPTIONS.map((option, index) => (
                <p
                  className={option.recommended ? "dk-opt is-picked" : "dk-opt"}
                  key={option.text}
                >
                  <i className="dk-radio" />
                  <span className="dk-opt-text">
                    <b>{option.text}</b>
                    {option.recommended ? <em>Recommended</em> : null}
                    <span>{option.why}</span>
                  </span>
                  <kbd>{index + 1}</kbd>
                </p>
              ))}
              <p className="dk-ask-note">
                <u>Add a note or your own answer</u>
                <kbd>3</kbd>
              </p>
              <p className="dk-ask-foot">
                Skip
                <span className="dk-btn dk-btn--primary dk-press">
                  Submit answer
                </span>
              </p>
            </div>
          </div>
        </div>
      </main>
      <Cursor />
    </>
  );
});

const TEST_FILES = [
  "test/totals.test.ts (6 tests) 9ms",
  "test/dates.test.ts (11 tests) 14ms",
  "test/csv.test.ts (4 tests) 5ms",
  "test/invoices-csv.test.ts (2 tests) 7ms",
  "test/routes/invoices.test.ts (9 tests) 61ms",
] as const;

const TERM_OPEN_AT = 1.5;

const TERM_STEP = 0.11;

function TermLine({
  index,
  children,
  className,
}: {
  index: number;
  children: ReactNode;
  className?: string;
}) {
  return (
    <p
      className={className ? `dk-line ${className}` : "dk-line"}
      style={at(TERM_OPEN_AT + 0.45 + index * TERM_STEP)}
    >
      {children}
    </p>
  );
}

function Edited({
  verb,
  file,
  added,
}: {
  verb: string;
  file: string;
  added: number;
}) {
  return (
    <p className="dk-tool">
      <I icon={Edit02Icon} size={15} />
      <span>
        {verb} <code>{file}</code>
      </span>
      <b className="dk-add">+{added}</b>
    </p>
  );
}

const CheckScene = memo(function CheckScene() {
  return (
    <>
      <Inbox open="check" />
      <main className="dk-main dk-chat">
        <div className="dk-col">
          <div className="dk-scroll">
            <p className="dk-tool dk-tool--lead">
              <I icon={Layers01Icon} size={15} />
              Explored 3 files, 1 search
              <span className="dk-took">26s</span>
            </p>
            <div className="dk-msg">
              <p>
                The repo already has a <code>toCsvRow</code> helper that quotes
                commas and quotes, and <code>formatCents</code> handles
                currency. I’ll build the export on those.
              </p>
            </div>
            <p className="dk-tools-head">
              Edited 3 files, ran 2 commands
              <span>· 21s</span>
              <I icon={ArrowDown01Icon} size={13} />
            </p>
            <Edited verb="Created" file="invoices-csv.ts" added={20} />
            <Edited verb="Edited" file="invoices.ts" added={11} />
            <Edited verb="Created" file="invoices-csv.test.ts" added={15} />
            <p className="dk-tool dk-tool--run">
              <I icon={ComputerTerminal01Icon} size={15} />
              <span>
                Ran <code>pnpm test</code>
              </span>
              <span className="dk-pass">32 passed</span>
              <I icon={ArrowDown01Icon} size={13} />
              <span className="dk-took">11s</span>
            </p>
            <div className="dk-unfold dk-term-wrap" style={at(TERM_OPEN_AT)}>
              <div>
                <div className="dk-term">
                  <div className="dk-term-cmd">
                    <p className="dk-term-label">
                      Command
                      <I icon={Copy01Icon} size={13} />
                    </p>
                    <p>$ pnpm test</p>
                  </div>
                  <div className="dk-term-out">
                    <p className="dk-term-label">
                      Output
                      <span
                        className="dk-exit dk-pop"
                        style={at(TERM_OPEN_AT + 0.45 + 10 * TERM_STEP)}
                      >
                        exit code 0
                      </span>
                      <I icon={Copy01Icon} size={13} />
                    </p>
                    <TermLine index={0} className="is-dim">
                      &gt; harbor-ledger@0.9 test
                    </TermLine>
                    <TermLine index={1} className="is-dim">
                      &gt; vitest run
                    </TermLine>
                    <TermLine index={2} className="is-gap">
                      {" RUN  v3.2.4"}
                    </TermLine>
                    {TEST_FILES.map((line, index) => (
                      <TermLine
                        index={3 + index}
                        className={index === 0 ? "is-gap" : undefined}
                        key={line}
                      >
                        {" "}
                        <span className="dk-ok">✓</span> {line}
                      </TermLine>
                    ))}
                    <TermLine index={8} className="is-gap">
                      {" Test Files  "}
                      <span className="dk-ok">5 passed</span> (5)
                    </TermLine>
                    <TermLine index={9}>
                      {"      Tests  "}
                      <span className="dk-ok">32 passed</span> (32)
                    </TermLine>
                    <TermLine index={10} className="is-dim">
                      {"   Duration  1.21s"}
                    </TermLine>
                  </div>
                </div>
              </div>
            </div>
            <div className="dk-shift-check" style={at(TERM_OPEN_AT)}>
              <p className="dk-tool">
                <I icon={ComputerTerminal01Icon} size={15} />
                <span>
                  Ran <code>pnpm typecheck</code>
                </span>
                <span className="dk-took">10s</span>
              </p>
              <div className="dk-msg">
                <p>CSV export is in place.</p>
                <ul>
                  <li>
                    <code>GET /invoices/export.csv</code> returns the filtered
                    invoice list with the table’s columns.
                  </li>
                  <li>
                    Totals use <code>formatCents</code>, so each row shows its
                    own currency.
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </div>
        <div className="dk-dock">
          <Composer agent="claude-code" />
        </div>
      </main>
      <Cursor />
    </>
  );
});

type TaskState = "backlog" | "todo" | "progress" | "review" | "done";

type Priority = "low" | "mid" | "high" | "urgent";

interface Task {
  id: string;
  title: string;
  priority: Priority;
  chat?: boolean;
}

const BOARD: readonly {
  name: string;
  state: TaskState;
  count: ReactNode;
  tasks: readonly Task[];
}[] = [
  {
    name: "Backlog",
    state: "backlog",
    count: 3,
    tasks: [
      {
        id: "HL-9",
        title: "Dark mode contrast on invoice badges",
        priority: "low",
      },
      {
        id: "HL-10",
        title: "Export payments to the accounting tool",
        priority: "mid",
      },
      {
        id: "HL-11",
        title: "Typo on payment confirmation page",
        priority: "low",
      },
    ],
  },
  {
    name: "Todo",
    state: "todo",
    count: 2,
    tasks: [
      {
        id: "HL-7",
        title: "Due date shows a day early in UTC-8 (#209)",
        priority: "urgent",
      },
      {
        id: "HL-8",
        title: "Recurring invoice preview in settings",
        priority: "mid",
      },
    ],
  },
  {
    name: "In Progress",
    state: "progress",
    count: <Swap from="3" to="2" />,
    tasks: [
      {
        id: "HL-2",
        title: "Fix 1-cent rounding difference on INV-0418",
        priority: "urgent",
      },
      {
        id: "HL-3",
        title: "Stop duplicate reminder emails (#212)",
        priority: "urgent",
      },
    ],
  },
  {
    name: "In Review",
    state: "review",
    count: <Swap from="1" to="2" />,
    tasks: [
      {
        id: "HL-1",
        title: "CSV export for invoices",
        priority: "high",
        chat: true,
      },
      { id: "HL-6", title: "Release notes for 1.4", priority: "mid" },
    ],
  },
  {
    name: "Done",
    state: "done",
    count: 2,
    tasks: [
      {
        id: "HL-4",
        title: "Date parser rejects impossible dates",
        priority: "mid",
      },
      {
        id: "HL-5",
        title: "Speed up invoice list for large accounts",
        priority: "high",
      },
    ],
  },
];

function ChatLink() {
  return (
    <span className="dk-chat-link">
      <AgentMark agent="claude-code" />
      <span>Claude Code</span>
      <b>Add CSV export</b>
    </span>
  );
}

function Card({ task }: { task: Task }) {
  return (
    <div
      className={
        task.chat
          ? "dk-card dk-card--drag"
          : task.id === "HL-6"
            ? "dk-card dk-card--bump"
            : "dk-card"
      }
    >
      <span className="dk-card-id">{task.id}</span>
      <b>{task.title}</b>
      <span className="dk-card-foot">
        <i className={`dk-prio dk-prio--${task.priority}`} />
        {task.chat ? <ChatLink /> : null}
      </span>
    </div>
  );
}

const JONAS_AT = 3.3;

const CHANNEL: readonly {
  who: "maya" | "jonas";
  name: string;
  role: string;
  time: string;
  text: ReactNode;
  link?: boolean;
  at?: number;
}[] = [
  {
    who: "maya",
    name: "Maya",
    role: "Founder",
    time: "4:57 PM",
    text: "Accounting asked for a CSV export of invoices. I started an agent on HL-1:",
    link: true,
  },
  {
    who: "jonas",
    name: "Jonas",
    role: "Engineer",
    time: "5:03 PM",
    text: "Nice. Keep the same columns as the invoice table so the totals match.",
  },
  {
    who: "maya",
    name: "Maya",
    role: "Founder",
    time: "5:45 PM",
    text: (
      <>
        Done: <code>GET /invoices/export.csv</code>, 32 tests passing. Moving it
        to review.
      </>
    ),
  },
  {
    who: "jonas",
    name: "Jonas",
    role: "Engineer",
    time: "5:52 PM",
    text: "Read the test run in the chat, it all checks out. Shipping it in 1.4 👍",
    at: JONAS_AT + 1.2,
  },
];

const BoardScene = memo(function BoardScene() {
  return (
    <>
      <main className="dk-main dk-board">
        <div className="dk-board-main">
          <p className="dk-board-head">
            <i className="dk-board-mark" />
            <b>Harbor Ledger</b>
            <span className="dk-seg">
              <span>
                <I icon={ListViewIcon} size={14} />
                List
              </span>
              <span className="is-on">
                <I icon={Layout2ColumnIcon} size={14} />
                Board
              </span>
            </span>
            <span className="dk-tb">
              <I icon={Refresh01Icon} />
            </span>
            <span className="dk-btn dk-btn--primary">
              <I icon={PlusSignIcon} size={14} />
              New task
            </span>
          </p>
          <div className="dk-cols">
            {BOARD.map((column) => (
              <section className="dk-colm" key={column.name}>
                <p className="dk-colm-head">
                  <i className={`dk-state dk-state--${column.state}`} />
                  {column.name}
                  <span>{column.count}</span>
                  <I icon={PlusSignIcon} size={14} />
                </p>
                {column.tasks.map((task) => (
                  <Card task={task} key={task.id} />
                ))}
              </section>
            ))}
          </div>
        </div>
        <aside className="dk-channel">
          <div className="dk-channel-head">
            <p>
              <b>#harbor-ledger</b>
              <span>Invoicing app: 1.4 release</span>
            </p>
            <I icon={PinIcon} />
            <I icon={InformationCircleIcon} />
            <I icon={Search01Icon} />
          </div>
          <p className="dk-day">
            <span>Today</span>
          </p>
          <div className="dk-msgs">
            {CHANNEL.map((message) => (
              <div
                className={
                  message.at === undefined ? "dk-post" : "dk-post dk-in"
                }
                style={message.at === undefined ? undefined : at(message.at)}
                key={message.time}
              >
                <span className={`dk-face dk-face--${message.who}`}>
                  {message.name[0]}
                </span>
                <p>
                  <span className="dk-post-head">
                    <b>{message.name}</b>
                    <span>{message.role}</span>
                    <span>{message.time}</span>
                  </span>
                  <span className="dk-post-text">{message.text}</span>
                  {message.link ? <ChatLink /> : null}
                </p>
              </div>
            ))}
            <p className="dk-typing" style={at(JONAS_AT)}>
              <span className="dk-typing-dots">
                <i />
                <i />
                <i />
              </span>
              Jonas is typing
            </p>
          </div>
          <div className="dk-channel-composer">
            <p>Message #harbor-ledger</p>
            <p>
              <I icon={AttachmentIcon} size={15} />
              <span className="dk-btn dk-btn--muted">
                <I icon={SentIcon} size={13} />
                Send
              </span>
            </p>
          </div>
        </aside>
      </main>
      <Cursor />
    </>
  );
});

function Cursor() {
  return (
    <span className="dk-cursor">
      <svg viewBox="0 0 20 24">
        <path
          d="M3 2.2v17.3l4.3-4.1 2.7 6.4 3-1.3-2.7-6.2h6z"
          transform="translate(0 1.1)"
          fill="rgb(0 0 0 / 0.22)"
          stroke="rgb(0 0 0 / 0.14)"
          strokeWidth="2.4"
          strokeLinejoin="round"
        />
        <path
          d="M3 2.2v17.3l4.3-4.1 2.7 6.4 3-1.3-2.7-6.2h6z"
          fill="#0b0b0c"
          stroke="#fff"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      </svg>
      <i />
    </span>
  );
}

const SCENES: Record<DeskScene, ComponentType> = {
  import: ImportScene,
  answer: AnswerScene,
  check: CheckScene,
  board: BoardScene,
};

const ALL_SCENES: readonly DeskScene[] = ["import", "answer", "check", "board"];

/**
 * A fixed-size macOS desktop (or iPhone screen on narrow viewports) scaled to fit its frame,
 * so every viewport sees the same layout. `run` restarts the scene's choreography.
 */
export function Desk({
  scene,
  run,
  warm = false,
  device = "mac",
}: {
  scene: DeskScene;
  run: number;
  warm?: boolean;
  device?: "mac" | "phone";
}) {
  const isPhone = device === "phone";
  const ref = useRef<HTMLDivElement>(null);
  const runRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const [mounted, setMounted] = useState<readonly DeskScene[]>(() => [scene]);
  const lastRunRef = useRef(run);

  useEffect(() => {
    setMounted((prev) => (prev.includes(scene) ? prev : [...prev, scene]));
  }, [scene]);

  useEffect(() => {
    if (!warm || mounted.length >= ALL_SCENES.length) return;
    let cancelled = false;

    const timer = window.setTimeout(
      () => {
        if (cancelled) return;
        startTransition(() => {
          setMounted((prev) => {
            const missing = ALL_SCENES.find((id) => !prev.includes(id));

            return missing ? [...prev, missing] : prev;
          });
        });
      },
      mounted.length === 1 ? 40 : 160,
    );

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [warm, mounted.length]);

  useEffect(() => {
    if (lastRunRef.current === run) return;
    lastRunRef.current = run;
    const container = runRef.current;

    if (!container) return;

    const frame = requestAnimationFrame(() => {
      const panel = container.querySelector<HTMLElement>(".dk-panel.is-active");

      if (!panel) return;

      for (const anim of panel.getAnimations({ subtree: true })) {
        if (anim instanceof CSSAnimation) {
          anim.cancel();
          anim.play();
        }
      }
    });

    return () => cancelAnimationFrame(frame);
  }, [run, scene]);

  useEffect(() => {
    const screen = ref.current;

    if (!screen) return;

    const fit = () => {
      const width = screen.clientWidth;

      if (width === 0) return;

      const small = isPhone || width < COMPACT_BELOW;

      setCompact(small);
      screen.style.setProperty(
        "--desk-fit",
        String(
          width /
            (isPhone ? PHONE_WIDTH : small ? COMPACT_WIDTH : DESIGN_WIDTH),
        ),
      );
    };

    fit();

    const observer = new ResizeObserver(fit);

    observer.observe(screen);

    return () => observer.disconnect();
  }, [isPhone]);

  const panelsToRender = mounted.includes(scene)
    ? mounted
    : [...mounted, scene];

  return (
    <div
      ref={ref}
      className={`desk-screen is-${scene}${compact || isPhone ? " is-compact" : ""}${isPhone ? " is-phone" : ""}`}
      aria-hidden="true"
    >
      <div className="desk">
        {isPhone ? null : <MenuBar />}
        <div className="walk-window" data-anchor="product-frame">
          <div className="dk">
            <div className="dk-run" ref={runRef}>
              <TopBar scene={scene} run={run} />
              <Rail scene={scene} run={run} />
              {panelsToRender.map((id) => {
                const Scene = SCENES[id];
                const activePanel = id === scene;

                return (
                  <div
                    className={`dk-panel dk-panel--${id}${activePanel ? " is-active" : ""}`}
                    key={id}
                    aria-hidden={!activePanel || undefined}
                  >
                    <Scene />
                  </div>
                );
              })}
              <Foot scene={scene} run={run} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
