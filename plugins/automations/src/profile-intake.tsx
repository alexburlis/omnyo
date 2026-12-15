import {
  useLayoutEffect,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useRpc } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { COMPACT_VIEWPORT_QUERY } from "@/components/ui/hooks/use-compact-viewport";
import { NativeSelect, Panel } from "../workflow-setup";
import type { LocalProfileSource, ProfileManifest } from "./profile-package.js";
import {
  checkProfileData,
  handlePattern,
  profileNameLimit,
  profileRoleLimit,
  isProfileName,
  readProfileFile,
} from "./profile-source.js";
import type {
  profileRpcContract,
  ProfileInstall,
  ProfileOption,
  ProfilePreview,
  ProfileProposal,
  ProfileReceipt,
} from "./profile-contract.js";
import { WORKFLOW_PACKAGE_MAX_BYTES } from "./workflow-package-data.js";

type Choice = { id: string; name: string };

type Source = {
  manifest: ProfileManifest;
  read: () => Promise<LocalProfileSource>;
};

type State =
  | { step: "choose" }
  | { step: "review"; preview: ProfilePreview; proposal: ProfileProposal }
  | { step: "unknown"; input: ProfileInstall }
  | { step: "saved"; receipt: ProfileReceipt; reopened: boolean }
  | { step: "export"; text: string };

let movingReview:
  | {
      entry: unknown;
      state: Extract<State, { step: "review" }>;
      open: boolean;
      options: ProfileOption[] | undefined;
      source: Source | undefined;
      destination: string;
      prior: string;
      name: string;
      handle: string;
    }
  | undefined;

type FolderReader = (
  id?: string,
) => Promise<{ selectionId: string; text: string } | null>;

const sourceLabel = {
  markdown: "Markdown",
  orca: "Orca folder · SOUL.md",
  package: "Omnyo package",
  rollback: "Prior import",
};

const rejected = `Choose a UTF-8 file up to 256 KiB. Use up to ${profileNameLimit} characters for the name and ${profileRoleLimit} for the role. Remove private data, commands and unsupported fields.`;

function roleText(value: string | null) {
  return (
    <pre className="min-w-0 whitespace-pre-wrap break-words font-sans text-sm [overflow-wrap:anywhere]">
      {value ?? "Absent"}
    </pre>
  );
}

function Summary({ preview }: { preview: ProfilePreview }) {
  const {
    proposed: { profile, workflow },
    current,
    manifest,
    unavailable,
    missingSkills,
  } = preview;

  return (
    <div className="min-w-0 space-y-3">
      <p>
        {sourceLabel[preview.source]} · {manifest.packageId} · Version{" "}
        {manifest.revision}
      </p>
      <p>Private to you · {preview.projectName} · No model use or charges</p>
      <p>
        Review access separately. Imported instructions cannot grant access or
        start jobs.
      </p>
      <p>
        Excludes private learning, conversations, files, connections,
        permissions and jobs. All schedules stay disabled.
      </p>
      {current && !preview.previous && (
        <>
          <p>
            Updating @{current.handle} · {current.profileId} · Revision{" "}
            {current.revision}
          </p>
          <p>
            Affects{" "}
            {current.assignments
              .map((a) => a.projectName + " (" + a.assignmentId + ")")
              .join(", ")}
            . This disables the shared profile and revokes existing grants in
            each project. Jobs keep their approved versions.
          </p>
        </>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        {(current || preview.collision) && (
          <div className="min-w-0">
            <h4 className="font-medium">Current role</h4>
            {roleText(
              preview.changes.find((change) => change.field === "role")
                ?.local ??
                preview.collision?.role ??
                null,
            )}
          </div>
        )}
        <div className="min-w-0">
          <h4 className="font-medium">Incoming role</h4>
          {roleText(manifest.profile.role)}
        </div>
      </div>
      <p>
        Draft · {profile.name} (@{profile.handle})
      </p>
      {profile.role !== manifest.profile.role && (
        <p>Keeping the current role.</p>
      )}
      <p>
        Requested capabilities ·{" "}
        {[
          ...new Set([
            ...profile.capabilities,
            ...preview.workflowCapabilities,
          ]),
        ].join(", ") || "None"}
      </p>
      {unavailable.length > 0 && (
        <p>
          Unsupported here · {unavailable.join(", ")}. Affected actions stay
          off.
        </p>
      )}
      {profile.skills.map((skill) => (
        <p key={skill.id}>
          {skill.id} · {skill.version} ·{" "}
          {skill.required ? "Required" : "Optional"} ·{" "}
          {missingSkills.includes(skill.id) ? "Missing" : "Installed"} ·{" "}
          {skill.sha256}
        </p>
      ))}
      {profile.skills.some(
        (skill) => skill.required && missingSkills.includes(skill.id),
      ) && (
        <p>
          Required skills are missing. Actions that need them stay disabled.
        </p>
      )}
      {profile.schedules.map((item) => (
        <p key={item.id}>
          {item.id} · Disabled · Host {item.hostTarget ?? "unassigned"} ·{" "}
          {JSON.stringify(item.trigger)}
        </p>
      ))}
      {workflow && (
        <details>
          <summary>Disabled workflow · {workflow.title}</summary>
          {roleText(JSON.stringify(workflow, null, 2))}
        </details>
      )}
      <details>
        <summary>Source and supported fields</summary>
        {roleText(preview.packageDigest)}
        {roleText(JSON.stringify(manifest, null, 2))}
      </details>
    </div>
  );
}

export function ProfileIntake({
  projects,
  children,
}: {
  projects: Choice[];
  children?: ReactNode;
}) {
  const rpc = useRpc<typeof profileRpcContract>();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<State>({ step: "choose" });
  const [projectId, setProject] = useState("");
  const [options, setOptions] = useState<ProfileOption[]>();
  const [destination, setDestination] = useState("new");
  const [prior, setPrior] = useState("");
  const [source, setSource] = useState<Source>();
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [invalid, setInvalid] = useState<"name" | "handle">();
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const handleInput = useRef<HTMLInputElement>(null);
  const status = useId();
  useLayoutEffect(() => {
    const draft = movingReview;
    movingReview = undefined;

    if (!draft || draft.entry !== window.history.state) return;

    setProject(draft.state.proposal.projectId);
    setOptions(draft.options);
    setDestination(draft.destination);
    setPrior(draft.prior);
    setName(draft.name);
    setHandle(draft.handle);
    setSource(draft.source);
    setState(draft.state);
    setOpen(draft.open);
  }, []);

  useLayoutEffect(() => {
    if (busy || state.step !== "review" || !window.matchMedia) return;

    const viewport = window.matchMedia(COMPACT_VIEWPORT_QUERY);
    const compact = viewport.matches;
    const entry = window.history.state;

    return () => {
      if (viewport.matches === compact || window.history.state !== entry)
        return;

      const draft = {
        entry,
        state,
        open,
        options,
        source,
        destination,
        prior,
        name,
        handle,
      };

      movingReview = draft;
      queueMicrotask(() => {
        if (movingReview === draft) movingReview = undefined;
      });
    };
  }, [busy, state, open, options, source, destination, prior, name, handle]);

  const selected = options?.find((item) => item.profileId === destination);

  const assignment = selected?.assignments.find(
    (a) => a.projectId === projectId,
  );

  const desktop = (
    globalThis as typeof globalThis & {
      omnyoDesktop?: { readOrcaRole?: FolderReader };
    }
  ).omnyoDesktop;

  useEffect(() => {
    if (open) heading.current?.focus();
  }, [open, state.step]);

  function close(cancelled = false) {
    setOpen(false);

    if (cancelled) {
      setState({ step: "choose" });
      setSource(undefined);
      setPrior("");
      setDestination("new");
      setName("");
      setHandle("");
      setInvalid(undefined);
      setMessage("Import cancelled. Existing profiles are unchanged.");
    }

    opener.current?.focus();
  }

  async function loadProject(id: string) {
    setProject(id);
    setOptions(undefined);
    setDestination("new");
    setPrior("");
    setMessage("");

    if (!id) return;
    setBusy(true);

    try {
      setOptions(await rpc.call("workflow_profile_options", { projectId: id }));
    } catch {
      setProject("");
      setMessage(
        "Profiles unavailable. Reconnect in a verified owner app and select the project again.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function choose(read: () => Promise<LocalProfileSource | null>) {
    setBusy(true);
    setMessage("");
    setPrior("");
    setInvalid(undefined);

    try {
      const data = await read();

      if (!data) return;
      checkProfileData(data);
      const manifest = await rpc.call("workflow_profile_inspect", data);
      setSource({
        manifest,
        read: async () => {
          const next = await read();

          if (!next || next.kind !== data.kind || next.text !== data.text)
            throw new Error("Source changed.");

          return next;
        },
      });
      setName(manifest.profile.name ?? "");
      setHandle(manifest.profile.handle ?? "");
    } catch {
      setSource(undefined);
      setMessage(rejected);
    } finally {
      setBusy(false);
    }
  }

  function fileSelected(file: File) {
    return choose(async () => {
      if (
        file.size > WORKFLOW_PACKAGE_MAX_BYTES ||
        !/\.(?:md|json|omnyoprofile)$/i.test(file.name)
      )
        throw new Error(rejected);

      return {
        kind: /\.md$/i.test(file.name) ? "markdown" : "package",
        text: readProfileFile(new Uint8Array(await file.arrayBuffer())),
      };
    });
  }

  function folderSelected(reader: FolderReader) {
    let id: string | undefined;

    return choose(async () => {
      const selection = await reader(id);

      if (!selection) return null;
      id = selection.selectionId;

      return { kind: "orca", text: selection.text };
    });
  }

  function existing() {
    if (!assignment || !selected) throw new Error("Select an assignment.");

    return {
      profileId: selected.profileId,
      assignmentId: assignment.assignmentId,
      generation: assignment.generation,
    };
  }

  async function review(choices: ProfileProposal["choices"] = {}) {
    setInvalid(undefined);
    setMessage("");

    if (!selected) {
      if (!isProfileName(name)) {
        setInvalid("name");
        nameInput.current?.focus();
        setMessage(
          `Enter a name up to ${profileNameLimit} characters. Luna is reserved.`,
        );

        return;
      }

      if (!handlePattern.test(handle) || !isProfileName(handle)) {
        setInvalid("handle");
        handleInput.current?.focus();
        setMessage(
          "Use 1–40 lowercase letters, digits, hyphens or underscores. @luna is reserved.",
        );

        return;
      }
    }

    setBusy(true);

    try {
      const input = prior
        ? { kind: "rollback" as const, receiptId: prior }
        : await source?.read();

      if (!input) throw new Error("Choose a source.");

      const proposal: ProfileProposal = {
        source: input,
        projectId,
        choices,
        requestId: crypto.randomUUID(),
        target: selected
          ? { kind: "update", ...existing() }
          : {
              kind: destination === "copy" ? "copy" : "new",
              name: name.trim(),
              handle,
            },
      };

      const preview = await rpc.call("workflow_profile_review", proposal);
      setState({ step: "review", preview, proposal });
    } catch {
      setMessage(
        "Couldn’t review this profile. Check owner access, the source and the selected assignment, then review again.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (state.step !== "review") return;
    const { preview, proposal } = state;

    const input: ProfileInstall = {
      ...proposal,
      kind: "profile",
      reviewId: preview.reviewId,
      digest: preview.digest,
    };

    setBusy(true);
    setMessage("");

    try {
      if (
        input.source.kind !== "rollback" &&
        (!source || (await source.read()).text !== input.source.text)
      )
        throw new Error("Source changed");
    } catch {
      setState({ step: "choose" });
      setSource(undefined);
      setMessage("Source changed or unavailable. Choose it again.");
      setBusy(false);

      return;
    }

    try {
      const result = await rpc.call("workflow_install", input);

      if (!("kind" in result)) throw new Error("No profile receipt.");
      setState({ step: "saved", receipt: result, reopened: false });
    } catch {
      setState({ step: "unknown", input });
    } finally {
      setBusy(false);
    }
  }

  async function check(input: ProfileInstall) {
    setBusy(true);

    try {
      const receipt = await rpc.call("workflow_profile_status", {
        projectId: input.projectId,
        requestId: input.requestId,
        digest: input.digest,
      });

      if (receipt) {
        setMessage("");
        setState({ step: "saved", receipt, reopened: true });
      } else {
        setMessage(
          "No saved revision found. Check the source and destination and review again.",
        );
        setState({ step: "choose" });
      }
    } catch {
      setMessage(
        "Reconnect in a verified owner app to check the saved revision.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function exportProfile() {
    setBusy(true);
    setMessage("");

    try {
      const { text } = await rpc.call("workflow_profile_export", {
        projectId,
        ...existing(),
      });

      setState({ step: "export", text });
    } catch {
      setMessage(
        "Can’t export this role. Check access and remove sensitive fields.",
      );
    } finally {
      setBusy(false);
    }
  }

  const preview = state.step === "review" ? state.preview : undefined;

  const title =
    state.step === "saved"
      ? "@" +
        state.receipt.handle +
        (state.reopened ? " · Saved revision" : " saved · Disabled")
      : state.step === "export"
        ? "Review portable fields"
        : state.step === "unknown"
          ? "Save unconfirmed"
          : preview?.previous
            ? "Previously imported"
            : preview?.collision
              ? "Two profiles share a handle"
              : preview
                ? "Review disabled draft"
                : "Import or export a profile";

  return (
    <div className="space-y-4">
      <div className="min-w-0 space-y-2 text-sm [overflow-wrap:anywhere] [&_summary]:min-h-7 pointer-coarse:[&_summary]:min-h-11 [&_button]:min-h-7 [&_button]:max-w-full [&_button]:h-auto [&_button]:whitespace-normal [&_input]:min-h-7 pointer-coarse:[&_button]:min-h-11 pointer-coarse:[&_select]:min-h-11 pointer-coarse:[&_input]:min-h-11 [&_:focus-visible]:outline-2 [&_:focus-visible]:outline-foreground forced-colors:[&_:focus-visible]:outline-[Highlight]">
        <Button
          ref={opener}
          variant="outline"
          aria-expanded={open}
          onClick={() => {
            if (!open && !invalid && state.step === "choose") setMessage("");
            setOpen(!open);
          }}
        >
          {open
            ? "Minimize profile review"
            : state.step === "choose"
              ? "Import or export a profile"
              : "Resume profile review"}
        </Button>
        <div
          hidden={!open}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();

            if (
              event.target instanceof HTMLInputElement ||
              event.target instanceof HTMLSelectElement
            )
              return;

            const disclosure =
              event.target instanceof Element
                ? event.target.closest("details[open]")
                : null;

            if (disclosure instanceof HTMLDetailsElement) {
              disclosure.open = false;
              disclosure.querySelector("summary")?.focus();
            } else close();
          }}
        >
          <Panel label="Profile package" className="space-y-3">
            <h3 ref={heading} tabIndex={-1} className="text-base font-semibold">
              {title}
            </h3>
            <fieldset disabled={busy} className="min-w-0 space-y-3">
              {state.step === "choose" && (
                <>
                  <label className="block">
                    Destination project
                    <NativeSelect
                      value={projectId}
                      onChange={(value) => void loadProject(value)}
                    >
                      <option value="">Choose project</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </NativeSelect>
                  </label>
                  <label className="block">
                    Workspace profile
                    <NativeSelect
                      value={destination}
                      onChange={(value) => {
                        setDestination(value);
                        setPrior("");
                      }}
                    >
                      <option value="new">New workspace draft</option>
                      <option value="copy">Save as a new profile</option>
                      {options?.map((item) => (
                        <option key={item.profileId} value={item.profileId}>
                          Update {item.name} (@{item.handle}) · {item.profileId}
                        </option>
                      ))}
                    </NativeSelect>
                  </label>
                  {selected && (
                    <>
                      <Button
                        variant="outline"
                        onClick={() => void exportProfile()}
                      >
                        Review export of @{selected.handle}
                      </Button>
                      {selected.history.length > 1 && (
                        <label className="block">
                          Restore a prior import
                          <NativeSelect value={prior} onChange={setPrior}>
                            <option value="">Use local file</option>
                            {selected.history.slice(1).map((item) => (
                              <option
                                key={item.receiptId}
                                value={item.receiptId}
                              >
                                Revision {item.revision}
                              </option>
                            ))}
                          </NativeSelect>
                        </label>
                      )}
                    </>
                  )}
                  {!prior && (
                    <>
                      <label className="block">
                        Omnyo profile package or Markdown role
                        <Input
                          type="file"
                          accept=".omnyoprofile,.json,.md"
                          onChange={(event) => {
                            const file = event.target.files?.[0];
                            event.target.value = "";

                            if (file) void fileSelected(file);
                          }}
                        />
                      </label>
                      {desktop?.readOrcaRole ? (
                        <Button
                          variant="outline"
                          onClick={() =>
                            desktop.readOrcaRole &&
                            folderSelected(desktop.readOrcaRole)
                          }
                        >
                          Choose Orca folder
                        </Button>
                      ) : (
                        <p>
                          Use the desktop app to import an Orca folder, or
                          choose SOUL.md as Markdown.
                        </p>
                      )}
                      {source && (
                        <p>
                          Selected version {source.manifest.revision} ·{" "}
                          {source.manifest.packageId}
                        </p>
                      )}
                    </>
                  )}
                  {!selected && (
                    <>
                      <label className="block">
                        Profile name
                        <Input
                          ref={nameInput}
                          value={name}
                          aria-invalid={invalid === "name"}
                          aria-describedby={
                            invalid === "name" ? status : undefined
                          }
                          onChange={(e) => {
                            setName(e.target.value);
                            setInvalid(undefined);
                          }}
                        />
                      </label>
                      <label className="block">
                        Handle without @
                        <Input
                          ref={handleInput}
                          value={handle}
                          aria-invalid={invalid === "handle"}
                          aria-describedby={
                            invalid === "handle" ? status : undefined
                          }
                          onChange={(e) => {
                            setHandle(e.target.value);
                            setInvalid(undefined);
                          }}
                        />
                      </label>
                    </>
                  )}
                  {!projectId || !options || (!source && !prior) ? (
                    <p>
                      {!projectId || !options
                        ? "Select a destination project to continue."
                        : "Choose a profile file or a prior revision to review."}
                    </p>
                  ) : null}
                  <Button
                    disabled={!projectId || !options || (!source && !prior)}
                    onClick={() => void review()}
                  >
                    Review profile
                  </Button>
                </>
              )}
              {preview && state.step === "review" && (
                <>
                  <Summary preview={preview} />
                  {preview.previous ? (
                    <p>
                      Already saved as @{preview.previous.handle}, revision{" "}
                      {preview.previous.revision}. Nothing changed.
                    </p>
                  ) : (
                    <>
                      {preview.collision && (
                        <p>
                          @{preview.collision.handle} belongs to{" "}
                          {preview.collision.profileId}. Choose a new handle or
                          explicitly select that profile to update it.
                        </p>
                      )}
                      {preview.changes.map((change) => (
                        <div key={change.field}>
                          <p>
                            {change.field} ·{" "}
                            {change.conflict
                              ? "Resolve conflict"
                              : change.selected === "local"
                                ? "Keep local"
                                : "Use incoming"}
                          </p>
                          {change.conflict && (
                            <>
                              <div>Previous import{roleText(change.base)}</div>
                              {change.field !== "role" && (
                                <div>
                                  Current{roleText(change.local)} Incoming
                                  {roleText(change.incoming)}
                                </div>
                              )}
                              <label>
                                Choose {change.field}
                                <NativeSelect
                                  value={change.selected ?? ""}
                                  onChange={(value) => {
                                    if (
                                      value === "local" ||
                                      value === "incoming"
                                    )
                                      void review({
                                        ...state.proposal.choices,
                                        [change.field]: value,
                                      });
                                  }}
                                >
                                  <option value="" disabled>
                                    Choose a version
                                  </option>
                                  <option value="local">Keep local</option>
                                  <option value="incoming">Use incoming</option>
                                </NativeSelect>
                              </label>
                            </>
                          )}
                        </div>
                      ))}
                      <Button
                        disabled={
                          !!preview.collision ||
                          preview.changes.some((c) => !c.selected)
                        }
                        onClick={() => void save()}
                      >
                        {prior
                          ? "Save prior version as disabled revision"
                          : selected
                            ? "Save disabled update"
                            : "Save disabled draft"}
                      </Button>
                    </>
                  )}
                  {!prior && (
                    <Button
                      variant="outline"
                      onClick={() => {
                        setDestination("copy");
                        setPrior("");
                        setState({ step: "choose" });
                      }}
                    >
                      Save as a new profile
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    onClick={() => setState({ step: "choose" })}
                  >
                    Change destination
                  </Button>
                </>
              )}
              {state.step === "unknown" && (
                <>
                  <p>
                    Check whether the revision was saved before trying again.
                  </p>
                  <Button onClick={() => void check(state.input)}>
                    Check saved revision
                  </Button>
                </>
              )}
              {state.step === "export" && (
                <>
                  <p>Only these fields will leave this workspace.</p>
                  {roleText(state.text)}
                  <a
                    className="inline-flex min-h-7 items-center underline pointer-coarse:min-h-11"
                    href={
                      "data:application/json;charset=utf-8," +
                      encodeURIComponent(state.text)
                    }
                    download="profile.omnyoprofile"
                  >
                    Download reviewed profile
                  </a>
                </>
              )}
              {state.step === "saved" && (
                <p>
                  Revision {state.receipt.revision} · {state.receipt.projectId}.
                  No permissions, learning or schedules were enabled.
                </p>
              )}
              {state.step !== "unknown" && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    if (state.step === "export" || state.step === "saved") {
                      setState({ step: "choose" });
                      setSource(undefined);
                      setPrior("");
                      void loadProject(projectId);
                    } else close(true);
                  }}
                >
                  {state.step === "export" || state.step === "saved"
                    ? "Done"
                    : preview
                      ? "Keep existing"
                      : "Cancel"}
                </Button>
              )}
            </fieldset>
          </Panel>
        </div>
        <p role="status" id={status}>
          {busy ? "Checking profile…" : message}
        </p>
      </div>
      {!open && children}
    </div>
  );
}
