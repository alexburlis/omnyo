import {
  Dialog,
  DialogContent,
  DialogClose,
  DialogTitle,
} from "@omnyo/shared-ui/dialog";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { Icon } from "@omnyo/shared-ui/icon";
import { MachinePlatformIcon } from "@omnyo/shared-ui/machine-platform-icon";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@omnyo/shared-ui/popover";
import { OmnyoLogo } from "@/components/ui/omnyo-logo";
import codex from "../../../../plugins/provider-codex/icons/codex.svg?inline";
import type { Setup } from "./inbox";
import { InboxMark } from "./inbox-list";
import "./new-chat.css";

type Props = {
  open: boolean;
  onClose: () => void;
  onCreate: (text: string, setup: Setup) => void;
  project: string;
  projects: string[];
  scenario: string;
};

const models = ["6.3-Astra High", "6.3-Astra Ultra", "6.3-Astra Medium"];

const machines = [
  { title: "Mac Pro", platform: "darwin", alias: "macos apple", ready: true },
  {
    title: "Shilu Macbook Pro",
    platform: "darwin",
    alias: "macos apple",
    ready: true,
  },
  { title: "3090 Fedora", platform: "linux", alias: "linux", ready: false },
  { title: "5080", platform: "win32", alias: "windows", ready: false },
  {
    title: "MacBook Air",
    platform: "darwin",
    alias: "macos apple",
    ready: false,
  },
] as const;

const unscoped = "No project";

const sampleFile = "recording-overlay.png";

const transcript = "Try pausing the waveform when the microphone is muted.";

const choices = {
  "Model and effort": models,
  Workspace: ["main", "launcher/dock", "New worktree"],
  Permissions: ["Ask for approval", "Read only"],
  Mode: ["Chat", "Plan"],
};

type Menu =
  | keyof typeof choices
  | "Voice input"
  | "Chat options"
  | "Machine setup";

type Lane = "Project" | "Machine";

type Target = {
  type: Lane;
  name: string;
  label: string;
  machine?: (typeof machines)[number];
};

function Mark({ target }: { target: Target }) {
  if (target.machine)
    return (
      <span className="nc-machine" data-online={target.machine.ready}>
        <MachinePlatformIcon
          platform={target.machine.platform}
          className="size-4"
        />
      </span>
    );

  return target.name === unscoped ? (
    <Icon name="Folder" className="size-4" />
  ) : (
    <InboxMark project={target.name} />
  );
}

function matchingTargets(
  targets: Target[],
  scope: Lane | "All" | null,
  query: string,
) {
  const needle = query.trim().toLowerCase();
  const words = needle.split(/\s+/);

  const score = ({ label }: Target) =>
    label.toLowerCase() === needle
      ? 2
      : Number(label.toLowerCase().startsWith(words[0]));

  return targets
    .filter(({ type, label, machine }) => {
      if (scope !== "All" && scope !== type) return false;
      const value = [label, machine?.alias].join(" ").toLowerCase();

      return words.every(
        (word) =>
          value.includes(word) ||
          word === type.toLowerCase() ||
          word === type.toLowerCase() + "s",
      );
    })
    .sort((a, b) => score(b) - score(a));
}

export function NewChat({
  open,
  onClose,
  onCreate,
  project,
  projects,
  scenario,
}: Props) {
  const message = useRef<HTMLTextAreaElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const options = useRef<HTMLButtonElement>(null);
  const modelButton = useRef<HTMLButtonElement>(null);
  const selection = useRef([0, 0]);
  const [branches, setBranches] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState("");
  const [file, setFile] = useState(false);
  const [model, setModel] = useState("6.3-Astra Ultra");
  const [mode, setMode] = useState("Chat");
  const [permissions, setPermissions] = useState("Ask for approval");
  const [fast, setFast] = useState(true);
  const [chosen, setChosen] = useState<string>();
  const [machine, setMachine] = useState<string>(machines[0].title);
  const [lane, setLane] = useState<Lane>("Project");

  const [menu, setMenu] = useState<{ name: Menu; anchor: HTMLElement } | null>(
    null,
  );

  const [find, setFind] = useState<Lane | "All" | null>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);

  const long = scenario === "long-names";
  const loading = scenario === "loading";
  const pending = (loading || scenario === "offline") && !ready;

  const names =
    scenario === "no-projects"
      ? []
      : projects.filter((name) => name !== unscoped && name !== "All projects");

  const projectRows: Target[] = [...names, unscoped].map((name, i) => ({
    type: "Project",
    name,
    label:
      long && i === 0
        ? "A very long project name for international dashboards"
        : name,
  }));

  const machineRows: Target[] = machines.map((host, i) => ({
    type: "Machine",
    name: host.title,
    label:
      long && i === 0
        ? "Engineering and design MacBook Pro workstation"
        : host.title,
    machine: host,
  }));

  const activeProject =
    projectRows.find((row) => row.name === (chosen ?? project)) ??
    projectRows[0];

  const activeMachine =
    machineRows.find((row) => row.name === machine) ?? machineRows[0];

  const hasWorkspace = activeProject.name !== unscoped;
  const destination = activeProject.name + "/" + machine;
  const branch = branches[destination] ?? "main";

  const matches = matchingTargets(
    [...projectRows, ...machineRows],
    find,
    query,
  );

  const canSend = !pending && !!draft.trim();

  function write() {
    const el = message.current;

    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(selection.current[0], selection.current[1]);
  }

  const attachMessage = useCallback((element: HTMLTextAreaElement | null) => {
    message.current = element;

    if (!element?.closest("[data-persistent-drawer-content]")) return;
    queueMicrotask(() => {
      if (!element.isConnected || element.closest("[inert]") || search.current)
        return;
      element.focus({ preventScroll: true });
      element.setSelectionRange(selection.current[0], selection.current[1]);
    });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;

    if (message.current) {
      if (message.current.closest(".nc-sheet")) write();

      return;
    }

    function beforeEditor(event: globalThis.KeyboardEvent) {
      if (
        message.current ||
        event.defaultPrevented ||
        event.isComposing ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.key.length !== 1 ||
        !(event.target instanceof HTMLElement) ||
        !event.target.matches(".nc-sheet")
      )
        return;
      const [start, end] = selection.current;
      const text = event.key;
      event.preventDefault();
      setDraft(
        (previous) => previous.slice(0, start) + text + previous.slice(end),
      );
      selection.current = [start + text.length, start + text.length];
    }

    document.addEventListener("keydown", beforeEditor);

    return () => document.removeEventListener("keydown", beforeEditor);
  }, [open]);

  function browse(kind: Lane | "All" | null) {
    setQuery("");
    setIndex(0);
    setFind(pending ? null : kind);
    setMenu(null);

    if (!kind || pending) write();
  }

  function choose(target: Target, anchor: HTMLElement) {
    if (target.machine && !target.machine.ready) {
      setMenu({ name: "Machine setup", anchor });

      return;
    }

    const nextProject = target.machine ? activeProject.name : target.name;
    const nextMachine = target.machine ? target.name : machine;
    setChosen(nextProject);
    setMachine(nextMachine);

    setLane(target.type);
    browse(null);
  }

  function dismiss() {
    if (message.current) remember(message.current);
    setMenu(null);
    setFind(null);
    setLane("Project");

    setChosen(draft || file ? activeProject.name : undefined);
    onClose();
  }

  function submit() {
    if (!canSend) return;

    if (scenario === "send-error" && !failed) {
      setFailed(true);
      setMenu(null);
      write();

      return;
    }

    onCreate(draft.trim(), {
      project: activeProject.name,
      machine,
      branch: hasWorkspace ? branch : "",
      model,
      mode,
      permissions,
      fast,
      files: file ? [sampleFile] : [],
    });
    selection.current = [0, 0];
    setDraft("");
    setFile(false);
    setFailed(false);
    setChosen(undefined);
    setMenu(null);
    setFind(null);
    setLane("Project");
  }

  function remember(el: HTMLTextAreaElement) {
    selection.current = [el.selectionStart, el.selectionEnd];
  }

  function insertTranscript() {
    const [start, end] = selection.current;
    const left = draft.slice(0, start);
    const right = draft.slice(end);

    const phrase =
      (/\S$/.test(left) ? " " : "") +
      transcript +
      (/^\S/.test(right) ? " " : "");

    const cursor = left.length + phrase.length;
    selection.current = [cursor, cursor];
    setDraft(left + phrase + right);
    setMenu(null);
  }

  useLayoutEffect(() => {
    const input = message.current;

    if (!input || !open) return;
    input.style.height = "0";
    input.style.height = input.scrollHeight + "px";
  }, [draft, open]);

  useLayoutEffect(() => {
    if (!open) return;

    if (find) {
      search.current?.focus({ preventScroll: true });
      document
        .getElementById("nc-hit-" + index)
        ?.scrollIntoView({ block: "nearest" });
    } else {
      message.current
        ?.closest(".nc-dialog")
        ?.querySelectorAll(".nc-items [aria-pressed=true]")
        .forEach((node) => node.scrollIntoView({ block: "nearest" }));
    }
  }, [open, lane, find, index, query, chosen, machine]);

  function shortcut(event: KeyboardEvent) {
    if (
      menu ||
      event.nativeEvent.isComposing ||
      (!event.metaKey && !event.ctrlKey)
    )
      return;
    const letter = event.key.toLowerCase();

    if (letter === "f") browse("All");
    else if (letter === "k" && options.current)
      setMenu({ name: "Chat options", anchor: options.current });
    else if (letter === "m" && event.shiftKey && modelButton.current)
      setMenu({ name: "Model and effort", anchor: modelButton.current });
    else if (letter === "n") browse(null);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  function focusLane(type: Lane) {
    setLane(type);
    requestAnimationFrame(() =>
      message.current
        ?.closest(".nc-dialog")
        ?.querySelector<HTMLElement>(
          '[data-lane="' + type + '"] [aria-pressed=true]',
        )
        ?.focus(),
    );
  }

  function targetButton(target: Target, hit?: number) {
    const active =
      (target.machine ? machine : activeProject.name) === target.name;

    const needs = !!target.machine && !target.machine.ready;

    return (
      <button
        type="button"
        className="nc-choice"
        key={target.type + target.name}
        id={hit !== undefined ? "nc-hit-" + hit : undefined}
        aria-label={
          target.type + " · " + target.label + (needs ? " · Needs setup" : "")
        }
        role={hit === undefined ? undefined : "option"}
        aria-selected={hit === undefined ? undefined : active}
        aria-pressed={hit === undefined ? active : undefined}
        data-hit={hit === index}
        tabIndex={active && hit === undefined ? 0 : -1}
        onClick={(event) => choose(target, event.currentTarget)}
        onKeyDown={(event) => {
          if (hit !== undefined) return;
          const key = event.key;

          if (key === "ArrowLeft" || key === "ArrowRight")
            focusLane(key === "ArrowLeft" ? "Project" : "Machine");
          else if (key === "ArrowUp" || key === "ArrowDown") {
            const buttons = Array.from(
              event.currentTarget.parentElement!.querySelectorAll("button"),
            );

            buttons[
              (buttons.indexOf(event.currentTarget) +
                buttons.length +
                (key === "ArrowUp" ? -1 : 1)) %
                buttons.length
            ].focus();
          } else return;
          event.preventDefault();
        }}
      >
        <Mark target={target} />
        <span className="truncate" title={target.label}>
          {target.label}
        </span>
        {find === "All" && <small>{target.type}</small>}
        {needs ? (
          <small>
            Set up <Icon name="ChevronRight" className="size-3" />
          </small>
        ) : (
          active && <Icon name="Check" />
        )}
      </button>
    );
  }

  function panel(name: Menu) {
    return {
      "aria-haspopup": "dialog" as const,
      "aria-expanded": menu?.name === name,
      onClick: (event: React.MouseEvent<HTMLButtonElement>) =>
        setMenu({ name, anchor: event.currentTarget }),
    };
  }

  function update(action: () => void) {
    action();
    setMenu(null);
  }

  const current = {
    "Model and effort": model,
    Workspace: branch,
    Mode: mode,
    Permissions: permissions,
  };

  const change = {
    "Model and effort": setModel,
    Workspace: (value: string) => {
      setBranches((previous) => ({ ...previous, [destination]: value }));
    },
    Mode: setMode,
    Permissions: setPermissions,
  };

  function menuItems(name: Menu) {
    const navigate = (next: Menu) =>
      setMenu((prev) => prev && { ...prev, name: next });

    if (name === "Machine setup")
      return (
        <>
          <p>
            This machine needs project setup. Your current machine stays
            selected.
          </p>
          <button onClick={() => setMenu(null)}>Back to new chat</button>
        </>
      );

    if (name === "Voice input")
      return (
        <>
          <p>Try a sample transcript. The microphone stays off.</p>
          <button onClick={insertTranscript}>
            <Icon name="Mic" />
            Insert sample transcript
          </button>
        </>
      );

    if (name === "Chat options")
      return (
        <>
          <button disabled={pending} onClick={() => browse("All")}>
            <Icon name="Search" />
            Search projects or machines
          </button>
          <button onClick={() => navigate("Model and effort")}>
            <Icon name="AiBrain01" />
            Change model
          </button>
          <button onClick={() => navigate("Mode")}>
            <Icon name="SlidersHorizontal" />
            Mode <small>{mode}</small>
          </button>
          <button onClick={() => navigate("Permissions")}>
            <Icon name="ShieldCheck" />
            Permissions <small>{permissions}</small>
          </button>
          <button
            aria-pressed={fast}
            onClick={() => update(() => setFast(!fast))}
          >
            <Icon name="Zap" />
            Fast mode {fast && <Icon name="Check" />}
          </button>
          <button onClick={() => update(() => setFile(!file))}>
            <Icon name="Paperclip" />
            {file ? "Remove" : "Attach"} sample image
          </button>
          <button onClick={() => navigate("Voice input")}>
            <Icon name="Mic" />
            Voice input
          </button>
          <hr />
          <button disabled={pending} onClick={() => browse("Project")}>
            <Icon name="Folder" />
            All projects
          </button>
          {hasWorkspace && (
            <button disabled={pending} onClick={() => navigate("Workspace")}>
              <Icon name="GitBranch" />
              Change workspace
            </button>
          )}
          <button disabled={!canSend} onClick={submit}>
            <Icon name="ArrowRight" />
            Start chat
          </button>
        </>
      );

    return (
      <>
        {choices[name].map((value) => (
          <button
            key={value}
            aria-pressed={value === current[name]}
            onClick={() => update(() => change[name](value))}
          >
            {value}
            {value === current[name] && <Icon name="Check" />}
          </button>
        ))}
        {name === "Workspace" && (
          <p>New worktrees start from main in this preview.</p>
        )}
      </>
    );
  }

  function destinationSection(type: Lane, rows: Target[]) {
    const projectLane = type === "Project";

    return (
      <section
        aria-label={projectLane ? "Projects" : "Machines"}
        data-lane={type}
        data-shown={lane === type}
      >
        <h3>
          {projectLane ? "Projects" : "Machine"}
          <button
            aria-label={
              projectLane
                ? "Browse all projects or choose No project"
                : "Find machine"
            }
            onClick={() => browse(type)}
          >
            <Icon name="Search" />
            {projectLane && "All " + names.length}
          </button>
        </h3>
        <div className="nc-items">
          {rows.map((target) => targetButton(target))}
          {projectLane && !names.length && (
            <p>No projects yet. You can start a chat here.</p>
          )}
        </div>
        {!projectLane && hasWorkspace && (
          <div className="nc-workspace">
            <h3>Workspace</h3>
            <button
              className="nc-choice"
              aria-label={"Workspace · " + branch}
              {...panel("Workspace")}
            >
              <Icon name="GitBranch" />
              <span className="truncate">{branch}</span>
              <Icon name="ArrowUpDown" />
            </button>
          </div>
        )}
      </section>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) dismiss();
      }}
    >
      <DialogContent
        className="nc-dialog flex max-w-none gap-0 p-0 translate-y-0"
        hideCloseButton
        overlayClassName="bg-black/50 backdrop-blur-[2px]"
        compactContentClassName="nc-sheet mt-0 mx-auto border-0 bg-transparent"
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          write();
        }}
        onEscapeKeyDown={(event) => {
          if (event.isComposing || menu) event.preventDefault();
          else if (find) {
            event.preventDefault();
            browse(null);
          }
        }}
        onKeyDown={shortcut}
      >
        <header>
          <OmnyoLogo className="size-5" />
          <DialogTitle className="text-[15px]">New chat</DialogTitle>
          <DialogClose aria-label="Close new chat">
            <Icon name="X" />
          </DialogClose>
        </header>
        <div className="nc-compose">
          <textarea
            ref={attachMessage}
            aria-label="New chat message"
            value={draft}
            rows={1}
            autoComplete="off"
            placeholder="What would you like to work on?"
            onFocus={() => setFind(null)}
            onSelect={(event) => remember(event.currentTarget)}
            onBlur={(event) => remember(event.currentTarget)}
            onChange={(event) => {
              setDraft(event.currentTarget.value);
              remember(event.currentTarget);
            }}
            onKeyDown={(event) => {
              if (
                event.key !== "Enter" ||
                event.shiftKey ||
                event.nativeEvent.isComposing ||
                event.keyCode === 229
              )
                return;
              event.preventDefault();
              submit();
            }}
          />
          {file && (
            <button
              className="nc-file"
              aria-label="Remove sample image"
              onClick={() => {
                setFile(false);
                write();
              }}
            >
              <Icon name="Paperclip" />
              {sampleFile}
              <Icon name="X" />
            </button>
          )}
          <div className="nc-tools">
            <button
              className="nc-plus"
              aria-label="Attach a sample image"
              onClick={() => {
                setFile(true);
                write();
              }}
            >
              <Icon name="Plus" />
            </button>
            <button
              className="nc-model"
              ref={modelButton}
              aria-label={"Model and effort · " + model}
              {...panel("Model and effort")}
            >
              <img src={codex} alt="" />
              <span className="truncate">
                <span>6.3-</span>
                {model.slice(4)}
              </span>
              <Icon name="ChevronDown" />
            </button>
            <button
              className="nc-fast"
              aria-label="Fast mode"
              aria-pressed={fast}
              onClick={() => {
                setFast(!fast);
                write();
              }}
            >
              <Icon name="Zap" />
            </button>
            <button
              className="nc-options"
              ref={options}
              aria-label="More chat options"
              {...panel("Chat options")}
            >
              <Icon name="MoreHorizontal" />
            </button>
            <button aria-label="Voice input" {...panel("Voice input")}>
              <Icon name="Mic" />
            </button>
            <button
              className="nc-send"
              aria-label="Start chat"
              disabled={!canSend}
              onClick={submit}
            >
              <Icon name="ArrowUp" />
            </button>
          </div>
        </div>
        {failed && (
          <div className="nc-error" role="alert">
            Couldn’t start chat. Your draft is still here.
            <button disabled={!canSend} onClick={submit}>
              Retry
            </button>
          </div>
        )}
        {pending ? (
          <div role="status" className="nc-status">
            <Icon name={loading ? "Clock" : "Laptop"} />
            <div>
              {loading ? "Finding available machines…" : "No machines online"}
              <p>
                {loading
                  ? "You can keep writing."
                  : "Reconnect a machine to start. Your draft is safe."}
              </p>
            </div>
            <button
              onClick={() => {
                setReady(true);

                if (loading) setMachine(machines[1].title);
                write();
              }}
            >
              {loading ? "Show results" : "Retry"}
            </button>
          </div>
        ) : find ? (
          <section aria-label="Destination search" className="nc-search">
            <div>
              <Icon name="Search" />
              <input
                ref={search}
                type="search"
                autoComplete="off"
                role="combobox"
                aria-expanded="true"
                aria-haspopup="listbox"
                aria-label="Search projects or machines"
                aria-controls="nc-matches"
                aria-activedescendant={
                  matches.length ? "nc-hit-" + index : undefined
                }
                placeholder={
                  find === "All"
                    ? "Search projects or machines…"
                    : find === "Project"
                      ? "Find a project…"
                      : "Find a machine…"
                }
                value={query}
                onChange={(event) => {
                  setIndex(0);
                  setQuery(event.currentTarget.value);
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;

                  if (event.key === "Enter")
                    document.getElementById("nc-hit-" + index)?.click();
                  else if (
                    event.key === "ArrowUp" ||
                    event.key === "ArrowDown"
                  ) {
                    if (matches.length)
                      setIndex(
                        (index +
                          matches.length +
                          (event.key === "ArrowUp" ? -1 : 1)) %
                          matches.length,
                      );
                  } else return;
                  event.preventDefault();
                }}
              />
              {query && (
                <button aria-label="Clear search" onClick={() => browse(find)}>
                  <Icon name="X" />
                </button>
              )}
              <button
                aria-label="Return to message"
                onClick={() => browse(null)}
              >
                Done
              </button>
            </div>
            <div
              className="nc-items"
              id="nc-matches"
              role="listbox"
              aria-label="Destinations"
            >
              {matches.map((target, hit) => targetButton(target, hit))}
              {!matches.length && (
                <p role="status">No projects or machines found</p>
              )}
            </div>
          </section>
        ) : (
          <>
            <div className="nc-tabs">
              {[activeProject, activeMachine].map((target) => (
                <button
                  key={target.type}
                  aria-label={"Choose " + target.type.toLowerCase()}
                  aria-pressed={lane === target.type}
                  onClick={() => focusLane(target.type)}
                >
                  <Mark target={target} />
                  <span className="truncate">{target.label}</span>
                  <Icon name="ChevronDown" />
                </button>
              ))}
              <button
                aria-label="Search projects and machines"
                onClick={() => browse("All")}
              >
                <Icon name="Search" />
              </button>
            </div>
            <div className="nc-destinations">
              {destinationSection("Project", projectRows)}
              {destinationSection("Machine", machineRows)}
            </div>
            <span className="sr-only" role="status">
              {[activeProject.name, machine, hasWorkspace ? branch : ""]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </>
        )}
        <Popover
          modal
          presentation="floating"
          open={!!menu}
          onOpenChange={(next) => {
            if (!next) setMenu(null);
          }}
        >
          {menu && <PopoverAnchor virtualRef={{ current: menu.anchor }} />}
          <PopoverContent
            className="nc-menu"
            aria-label={menu?.name}
            align="center"
            collisionPadding={10}
            onCloseAutoFocus={(event) => {
              event.preventDefault();

              if (search.current) search.current.focus();
              else write();
            }}
          >
            {menu && (
              <>
                <header>
                  {menu.name}
                  <button
                    aria-label="Close options"
                    onClick={() => setMenu(null)}
                  >
                    <Icon name="X" />
                  </button>
                </header>
                {menuItems(menu.name)}
              </>
            )}
          </PopoverContent>
        </Popover>
      </DialogContent>
    </Dialog>
  );
}
