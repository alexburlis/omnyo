import { Tabs, TabsContent, TabsList, TabsTrigger } from "@omnyo/shared-ui/tabs";
import { useEffect, useId, useReducer, useRef, useState } from "react";
import { experimental_Icon as Icon, Markdown, useSdk } from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";
import { Notice } from "@omnyo/shared-ui/notice";
import { canEditSource, type InstalledSource, type SkillWorkspace } from "./library-view";
import { initialInspectorMode, inspectorTransition } from "./ui-fsm";

type Content = { content: string; revision: string };

type PackageFiles = { files: string[]; truncated: boolean };

type Read<T> = { key: string; value: T } | { key: string; error: string };

const frontmatter = /^(?:\uFEFF)?---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)\r?\n?/;

export function LoadIssue({
  title,
  problem,
  retry,
}: {
  title: string;
  problem: string;
  retry(): void;
}) {
  return (
    <Notice
      tone="error"
      role="alert"
      className="sd-banner"
      heading={title}
      actions={
        <Button variant="soft" size="xs" onClick={retry} type="button">
          Try again
        </Button>
      }
    >
      {problem}
    </Notice>
  );
}

export function SkillInspector({
  source,
  variants,
  workspace,
  hostId,
  localServer,
  providerLabel,
  scopeLabel,
  onSource,
  onSavePrompt,
  onRemoved,
}: {
  source: InstalledSource;
  variants: InstalledSource[];
  workspace: SkillWorkspace;
  hostId: string | undefined;
  localServer: boolean;
  providerLabel(provider: string | null): string;
  scopeLabel(scope: string): string;
  onSource(sourceId: string): void;
  onSavePrompt(content: string): void;
  onRemoved(): void;
}) {
  const sdk = useSdk();
  const sourceGroup = useId();
  const [tab, setTab] = useState<"overview" | "files">("overview");
  const [file, setFile] = useState("SKILL.md");
  const [overview, setOverview] = useState<Read<Content> | null>(null);
  const [fileContent, setFileContent] = useState<Read<Content> | null>(null);
  const [files, setFiles] = useState<Read<PackageFiles> | null>(null);
  const [reload, setReload] = useState(0);
  const [mode, dispatch] = useReducer(inspectorTransition, undefined, initialInspectorMode);
  const mounted = useRef(true);
  const mutationBusy = useRef(false);
  const { projectId, environmentId } = workspace;
  const sourceKey = JSON.stringify([projectId, environmentId, source.id, reload]);
  const fileKey = JSON.stringify([sourceKey, file]);

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
      mutationBusy.current = false;
    };
  }, []);

  useEffect(() => {
    const request = new AbortController();

    const read = async () => {
      if (source.scope === "shared-project" || source.scope === "shared-user") {
        if (hostId === undefined && !localServer)
          throw new Error("The selected workspace has no available source host.");

        const result = await sdk.files.read({
          hostId,
          path: source.filePath,
          signal: request.signal,
        });

        if (result.contentEncoding !== "utf8")
          throw new Error("The selected skill is not a UTF-8 Markdown file.");

        return { content: result.content, revision: result.sha256 };
      }

      return sdk.skills.getContent({
        projectId,
        environmentId,
        skillId: source.id,
        path: "SKILL.md",
        signal: request.signal,
      });
    };

    void read()
      .then((value) => {
        if (!request.signal.aborted) setOverview({ key: sourceKey, value });
      })
      .catch((reason) => {
        if (!request.signal.aborted)
          setOverview({
            key: sourceKey,
            error: reason instanceof Error ? reason.message : "Try again.",
          });
      });

    return () => request.abort();
  }, [
    sdk,
    environmentId,
    hostId,
    localServer,
    projectId,
    source.filePath,
    source.id,
    source.scope,
    sourceKey,
  ]);

  useEffect(() => {
    if (tab !== "files") return;
    const request = new AbortController();

    void sdk.skills
      .listFiles({
        projectId,
        environmentId,
        skillId: source.id,
        signal: request.signal,
      })
      .then((value) => {
        if (!request.signal.aborted) setFiles({ key: sourceKey, value });
      })
      .catch((reason) => {
        if (!request.signal.aborted)
          setFiles({
            key: sourceKey,
            error: reason instanceof Error ? reason.message : "Try again.",
          });
      });

    return () => request.abort();
  }, [sdk, environmentId, projectId, source.id, sourceKey, tab]);

  useEffect(() => {
    if (tab !== "files" || file === "SKILL.md") return;
    const request = new AbortController();

    void sdk.skills
      .getContent({
        projectId,
        environmentId,
        skillId: source.id,
        path: file,
        signal: request.signal,
      })
      .then((value) => {
        if (!request.signal.aborted) setFileContent({ key: fileKey, value });
      })
      .catch((reason) => {
        if (!request.signal.aborted)
          setFileContent({
            key: fileKey,
            error: reason instanceof Error ? reason.message : "Try again.",
          });
      });

    return () => request.abort();
  }, [sdk, environmentId, file, fileKey, projectId, source.id, tab]);

  function retry() {
    setReload((current) => current + 1);
  }

  async function saveInstructions() {
    if (mode.kind !== "editing" || mutationBusy.current || mode.value.trim() === "") return;
    mutationBusy.current = true;
    const content = mode.prefix + mode.value;
    const revision = mode.revision;
    dispatch({ type: "start_save" });

    try {
      const result = await sdk.skills.update({
        projectId,
        environmentId,
        skillId: source.id,
        revision,
        content,
      });

      if (!mounted.current) return;
      setOverview({ key: sourceKey, value: { content, revision: result.revision } });
      dispatch({ type: "save_succeeded" });
    } catch (reason) {
      if (mounted.current) {
        dispatch({
          type: "save_failed",
          error: reason instanceof Error ? reason.message : "Try again.",
        });
      }
    } finally {
      mutationBusy.current = false;
    }
  }

  async function removeSkill() {
    if (mode.kind !== "confirm_delete" || mutationBusy.current) return;
    mutationBusy.current = true;
    dispatch({ type: "start_delete" });

    try {
      await sdk.skills.remove({ projectId, environmentId, skillId: source.id });

      if (!mounted.current) return;
      onRemoved();
    } catch (reason) {
      if (mounted.current) {
        dispatch({
          type: "delete_failed",
          error: reason instanceof Error ? reason.message : "The skill could not be deleted.",
        });
      }
    } finally {
      mutationBusy.current = false;
    }
  }

  const selectedContent =
    tab === "overview" || file === "SKILL.md"
      ? overview?.key === sourceKey
        ? overview
        : null
      : fileContent?.key === fileKey
        ? fileContent
        : null;

  const packageFiles = files?.key === sourceKey ? files : null;
  const isEditingOrSaving = mode.kind === "editing" || mode.kind === "saving";

  return (
    <>
      <fieldset className="sd-source-set">
        <legend>Source</legend>
        {variants.map((candidate) => (
          <label key={candidate.id} className="sd-source-card">
            <input
              type="radio"
              name={sourceGroup}
              checked={candidate.id === source.id}
              disabled={mode.kind !== "viewing"}
              onChange={() => onSource(candidate.id)}
            />
            <span>
              <strong>{scopeLabel(candidate.scope)}</strong>
              <small>{candidate.pluginId ?? providerLabel(candidate.provider)}</small>
              <code>{candidate.filePath}</code>
            </span>
          </label>
        ))}
      </fieldset>
      <Tabs
        value={tab}
        onValueChange={(value) => {
          if (value === "overview" || value === "files") setTab(value);
        }}
        className="mt-3"
      >
        <TabsList aria-label="Skill views">
          <TabsTrigger value="overview" disabled={isEditingOrSaving}>
            Overview
          </TabsTrigger>
          <TabsTrigger value="files" disabled={mode.kind !== "viewing"}>
            Files
          </TabsTrigger>
        </TabsList>
        <TabsContent value={tab}>
          {tab === "files" &&
            (packageFiles === null ? (
              <p role="status" className="sd-muted">
                Loading files…
              </p>
            ) : "error" in packageFiles ? (
              <LoadIssue title="Files could not load" problem={packageFiles.error} retry={retry} />
            ) : (
              <div className="sd-file-picker">
                <label>
                  Package file
                  <select value={file} onChange={(event) => setFile(event.target.value)}>
                    {packageFiles.value.files.map((path) => (
                      <option key={path}>{path}</option>
                    ))}
                  </select>
                </label>
                {packageFiles.value.truncated ? (
                  <p className="sd-muted">Only the first files are shown.</p>
                ) : null}
              </div>
            ))}
          {mode.kind === "editing" || mode.kind === "saving" ? (
            <form
              className="sd-form"
              onSubmit={(event) => {
                event.preventDefault();
                void saveInstructions();
              }}
            >
              <label>
                Instructions
                <textarea
                  autoFocus
                  rows={14}
                  maxLength={1_000_000 - mode.prefix.length}
                  disabled={mode.kind === "saving"}
                  value={mode.value}
                  onChange={(event) => dispatch({ type: "edit_value", value: event.target.value })}
                />
              </label>
              {mode.kind === "editing" && mode.error && (
                <Notice
                  tone="error"
                  role="alert"
                  className="sd-banner"
                  heading="Instructions were not saved"
                  meta="Copy your edit before reopening the latest instructions."
                >
                  {mode.error}
                </Notice>
              )}
              <div className="sd-actions">
                <Button disabled={mode.kind === "saving" || mode.value.trim() === ""} type="submit">
                  {mode.kind === "saving" ? "Saving…" : "Save instructions"}
                </Button>
                <Button
                  variant="outline"
                  disabled={mode.kind === "saving"}
                  type="button"
                  onClick={() => {
                    const hadError = mode.kind === "editing" && mode.error !== "";
                    dispatch({ type: "cancel_edit" });

                    if (hadError) retry();
                  }}
                >
                  {mode.kind === "editing" && mode.error ? "Discard and reload" : "Cancel"}
                </Button>
              </div>
            </form>
          ) : selectedContent === null ? (
            <p className="sd-muted" role="status">
              Loading instructions…
            </p>
          ) : "error" in selectedContent ? (
            <LoadIssue
              title="This source could not be read"
              problem={selectedContent.error}
              retry={retry}
            />
          ) : tab === "files" ? (
            <pre className="sd-file-content">{selectedContent.value.content}</pre>
          ) : (
            <>
              {mode.kind === "viewing" && mode.status && (
                <p role="status" className="sd-muted">
                  {mode.status}
                </p>
              )}
              <div className="sd-actions">
                {canEditSource(source) && (
                  <Button
                    variant="outline"
                    type="button"
                    disabled={mode.kind !== "viewing"}
                    onClick={() => {
                      const content = selectedContent.value.content;
                      const prefix = frontmatter.exec(content)?.[0] ?? "";
                      dispatch({
                        type: "enter_edit",
                        prefix,
                        value: content.slice(prefix.length),
                        revision: selectedContent.value.revision,
                      });
                    }}
                  >
                    <Icon name="Edit" aria-hidden="true" />
                    Edit instructions
                  </Button>
                )}
                <Button
                  variant="ghost"
                  type="button"
                  onClick={() =>
                    onSavePrompt(selectedContent.value.content.replace(frontmatter, ""))
                  }
                >
                  Save as prompt
                </Button>
                <Button
                  variant="ghost"
                  type="button"
                  onClick={() => {
                    const url = URL.createObjectURL(
                      new Blob([selectedContent.value.content], {
                        type: "text/markdown;charset=utf-8",
                      }),
                    );

                    const link = document.createElement("a");
                    link.href = url;
                    link.download = `${source.name.replace(/[^a-z0-9_-]+/giu, "-") || "skill"}.md`;
                    link.click();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                  }}
                >
                  <Icon name="Download" aria-hidden="true" /> Export Markdown
                </Button>
                {canEditSource(source) &&
                  (mode.kind === "confirm_delete" || mode.kind === "deleting" ? (
                    <div className="sd-notice">
                      <p>Delete this skill and its package files from this workspace?</p>
                      <div className="sd-actions">
                        <Button
                          variant="destructive"
                          type="button"
                          disabled={mode.kind === "deleting"}
                          onClick={() => void removeSkill()}
                        >
                          {mode.kind === "deleting" ? "Deleting…" : "Delete skill"}
                        </Button>
                        <Button
                          variant="outline"
                          type="button"
                          disabled={mode.kind === "deleting"}
                          onClick={() => dispatch({ type: "cancel_delete" })}
                        >
                          Cancel
                        </Button>
                      </div>
                      {mode.kind === "confirm_delete" && mode.error && (
                        <p role="alert" className="sd-notice-footer">
                          {mode.error}
                        </p>
                      )}
                    </div>
                  ) : (
                    <Button
                      variant="ghost"
                      type="button"
                      onClick={() => dispatch({ type: "prompt_delete" })}
                    >
                      Delete…
                    </Button>
                  ))}
              </div>
              <Markdown
                content={selectedContent.value.content.replace(frontmatter, "")}
                className="sd-markdown"
              />
            </>
          )}
        </TabsContent>
      </Tabs>
    </>
  );
}
