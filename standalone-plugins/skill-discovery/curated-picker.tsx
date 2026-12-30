import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  useComposer,
  useRpc,
  useSdk,
  experimental_useProviders,
  experimental_usePluginId,
  type ComposerDraftSnapshot,
  type ComposerMention,
} from "@omnyo/plugin-sdk/app";
import { curatedMentionProviderId, curatedRpc, type CuratedEntry } from "./curated-contract";
import { CuratedBrowser, type InstalledChoice } from "./curated-browser";
import { nativeSkillMention, replaceSkillMention, sameSkillPath } from "./curated-draft";
import type { InstalledSource } from "./library-view";
import { initialPickerState, pickerTransition, type PickerContext } from "./ui-fsm";

type Choice = NonNullable<Extract<ComposerMention, { kind: "command" }>["skillSelection"]>;

export const curatedPopupId = "find-skills";

export function CuratedPicker({ initialSkillQuery = "" }: { initialSkillQuery?: string } = {}) {
  const composer = useComposer();
  const sdk = useSdk();
  const rpc = useRpc<typeof curatedRpc>();

  type Snapshot = Awaited<ReturnType<typeof sdk.projects.commandCatalog>>;

  const [discovery, setDiscovery] = useState<{ key: string; result: Snapshot } | null>(null);

  const catalog =
    discovery?.key === JSON.stringify([composer.key, composer.scope, composer.selection])
      ? discovery.result
      : null;

  const hostId =
    composer.scope.kind === "new-thread" && composer.selection?.environment?.type === "host"
      ? composer.selection.environment.hostId
      : null;

  const route = (ctx: PickerContext) => ({
    projectId: ctx.workspace.projectId,
    provider: ctx.providerId,
    ...(ctx.workspace.environmentId
      ? { environmentId: ctx.workspace.environmentId }
      : hostId
        ? { hostId }
        : {}),
  });

  const providers = experimental_useProviders();
  const pluginId = experimental_usePluginId();
  const [picker, dispatch] = useReducer(pickerTransition, undefined, initialPickerState);
  const mounted = useRef(true);
  const installAbort = useRef<AbortController | null>(null);
  const selectionKey = JSON.stringify([composer.key, composer.scope, composer.selection]);
  const currentKey = useRef(selectionKey);
  currentKey.current = selectionKey;

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
      installAbort.current?.abort();
      installAbort.current = null;
    };
  }, []);

  useEffect(() => {
    installAbort.current?.abort();
    installAbort.current = null;

    const abort = new AbortController();
    dispatch({ type: "load_start" });

    async function load() {
      let next: PickerContext | null = null;

      if (composer.scope.kind === "new-thread") {
        const projectId = composer.selection?.projectId ?? composer.scope.projectId;
        const providerId = composer.selection?.providerId;
        const environment = composer.selection?.environment;

        if (projectId && providerId) {
          let canInstall = false;

          if (environment?.type === "reuse") {
            const selected = await sdk.environments.get({
              environmentId: environment.environmentId,
              signal: abort.signal,
            });

            canInstall = selected.projectId === projectId && Boolean(selected.path);
          } else if (environment?.type !== "provider") {
            const project = await sdk.projects.get({ projectId, signal: abort.signal });
            const source = project.sources.find((candidate) => candidate.isDefault);
            canInstall =
              project.kind === "personal"
                ? true
                : !!source &&
                  (environment?.type !== "host" ||
                    ((!environment.hostId || source.hostId === environment.hostId) &&
                      environment.workspace.type === "unmanaged" &&
                      (environment.workspace.path === null ||
                        sameSkillPath(environment.workspace.path, source.path))));
          }

          next = {
            workspace: {
              projectId,
              environmentId: environment?.type === "reuse" ? environment.environmentId : null,
            },
            providerId,
            canInstall,
          };
        }
      } else {
        const thread = await sdk.threads.get({
          threadId: composer.scope.threadId,
          signal: abort.signal,
        });

        let canInstall = false;

        if (thread.environmentId) {
          canInstall = Boolean(
            (
              await sdk.environments.get({
                environmentId: thread.environmentId,
                signal: abort.signal,
              })
            ).path,
          );
        } else {
          const project = await sdk.projects.get({
            projectId: thread.projectId,
            signal: abort.signal,
          });

          canInstall =
            project.kind === "personal" || project.sources.some((source) => source.isDefault);
        }

        next = {
          workspace: { projectId: thread.projectId, environmentId: thread.environmentId },
          providerId: composer.selection?.providerId ?? thread.providerId,
          canInstall,
        };
      }

      if (abort.signal.aborted) return;

      let loadedSources: InstalledSource[] = [];

      if (next !== null) {
        const loadCatalog = async () => {
          if (!next) return;

          try {
            const result = await sdk.projects.commandCatalog({
              ...route(next),
              signal: abort.signal,
            });

            if (!abort.signal.aborted && result?.skillStatus)
              setDiscovery({ key: selectionKey, result });
          } catch {
            /* Older coordinators still expose the installed skill list. */
          }
        };

        void loadCatalog();

        const inventory = await sdk.skills.list({
          ...next.workspace,
          hostId: hostId ?? undefined,
          signal: abort.signal,
        });

        if (abort.signal.aborted) return;

        const hideProjectSkills =
          composer.scope.kind === "new-thread" &&
          composer.selection?.environment?.type === "provider";

        loadedSources = hideProjectSkills
          ? inventory.skills.filter(
              (source) =>
                source.scope.endsWith("user") ||
                source.scope === "omnyo-builtin" ||
                source.scope === "plugin",
            )
          : inventory.skills;
      }

      if (!abort.signal.aborted) {
        dispatch({ type: "load_succeeded", context: next, sources: loadedSources });
      }
    }

    void load().catch((cause) => {
      if (!abort.signal.aborted) {
        dispatch({
          type: "load_failed",
          error: cause instanceof Error ? cause.message : "Installed skills could not load.",
        });
      }
    });

    return () => abort.abort();
  }, [sdk, composer, selectionKey]);

  const context = picker.kind === "ready" ? picker.context : null;
  const sources = picker.kind === "ready" ? picker.sources : [];

  const error =
    picker.kind === "failed" ? picker.error : picker.kind === "ready" ? picker.actionError : "";

  const trigger =
    providers.providers
      .find((provider) => provider.id === context?.providerId)
      ?.composerActions.find((action) => action.kind === "skills")?.trigger ?? null;

  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const next = catalog?.skillStatus?.offline.reduce(
      (time, hint) => (hint.expiresAt > now ? Math.min(time, hint.expiresAt) : time),
      Infinity,
    );

    if (!next || !Number.isFinite(next)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(1, next - Date.now() + 1));

    return () => clearTimeout(timer);
  }, [catalog, now]);

  const installed: InstalledChoice[] = useMemo(() => {
    const compatible = sources.filter(
      (source) => source.provider === null || source.provider === context?.providerId,
    );

    const byName = new Map<string, { source: InstalledSource; count: number }>();

    for (const source of compatible) {
      const existing = byName.get(source.name);

      if (!existing) {
        byName.set(source.name, { source, count: 1 });
        continue;
      }

      const prefersCurrent =
        existing.source.scope === source.scope &&
        existing.source.provider !== context?.providerId &&
        source.provider === context?.providerId;

      byName.set(source.name, {
        source: prefersCurrent ? source : existing.source,
        count: existing.count + 1,
      });
    }

    const rows: InstalledChoice[] = [];

    const row = (id: string, name: string, description: string): InstalledSource => ({
      id,
      name,
      description,
      scope: "shared-user",
      provider: null,
      pluginId: null,
      manageable: false,
      registrySkillId: null,
      filePath: "",
    });

    for (const command of catalog?.commands ?? []) {
      if (command.source !== "skill" || !command.skillChoices?.length) continue;
      byName.delete(command.name);

      for (const variant of command.skillChoices) {
        rows.push({
          source: row(variant.id, command.name, variant.description),
          sourceLabel: variant.label,
          choiceId: variant.id,
          disabledReason: trigger === null ? "This provider does not support skill pills." : null,
        });
      }
    }

    for (const [index, hint] of (catalog?.skillStatus?.offline ?? []).entries()) {
      if (hint.expiresAt > now)
        rows.push({
          source: row("offline-" + index, hint.name, ""),
          sourceLabel: hint.label,
          disabledReason: hint.label + " is offline. Reconnect to use this skill.",
        });
    }

    return [
      ...rows,
      ...[...byName.values()].map(({ source, count }) => ({
        source,
        variantCount: count,
        disabledReason: trigger === null ? "This provider does not support skill pills." : null,
      })),
    ];
  }, [sources, context, trigger, catalog, now]);

  function finish() {
    composer.experimental_closePopup();
    composer.focus();
  }

  async function chooseSource(source: InstalledSource) {
    const row = installed.find((item) => item.source === source);

    if (!row || row.disabledReason) return;

    if (!row.choiceId || !context) {
      insertInstalled(source);

      return;
    }

    const draft = composer.draft;

    const verified = await sdk.projects.commandCatalog({
      ...route(context),
      verifySkill: source.name,
      verifySkillId: row.choiceId,
    });

    if (!unchanged(draft, selectionKey)) return;

    const item = verified.commands
      .find((cmd) => cmd.source === "skill" && cmd.name === source.name)
      ?.skillChoices?.find((choice) => choice.id === row.choiceId);

    if (!item?.revision || item.unavailable)
      throw new Error("Source unavailable. Reconnect it or choose another copy.");

    const selection: Choice = {
      version: 1,
      id: item.id,
      revision: item.revision,
      label: item.label,
    };

    if (context.workspace.environmentId) selection.environmentId = context.workspace.environmentId;
    insertInstalled(source, null, selection);
  }

  function insertInstalled(
    source: InstalledSource,
    useOnceReference?: string | null,
    selection?: Choice,
  ) {
    if (trigger === null)
      throw new Error(
        "This provider does not support skill pills. Open Skill Library to use the exact source.",
      );

    const mention = nativeSkillMention(source, trigger);

    if (selection && mention.kind === "command") mention.skillSelection = selection;

    const duplicate = composer.draft.mentions.find(
      (mention) =>
        mention.kind === "command" && mention.source === "skill" && mention.name === source.name,
    );

    if (duplicate) {
      if (selection) composer.replace((draft) => replaceSkillMention(draft, duplicate, mention));
      finish();

      return;
    }

    const replacing =
      useOnceReference &&
      composer.draft.mentions.find(
        (mention) =>
          mention.kind === "plugin" &&
          mention.pluginId === pluginId &&
          mention.provider === curatedMentionProviderId &&
          mention.id === useOnceReference,
      );

    if (replacing) {
      composer.replace((draft) => replaceSkillMention(draft, replacing, mention));
    } else composer.insert([mention, " "]);
    finish();
  }

  function unchanged(draft: ComposerDraftSnapshot, key: string) {
    return (
      mounted.current &&
      currentKey.current === key &&
      composer.draft === draft &&
      !composer.isSubmitting
    );
  }

  async function chooseCurated(entry: CuratedEntry, generation: string) {
    const label = `Use once: ${entry.name}`;

    const draft = composer.draft;
    const key = currentKey.current;
    const { reference } = await rpc.call("catalogPrepare", { id: entry.id, generation });

    if (!unchanged(draft, key))
      throw new Error("The draft changed. Choose the skill again to add it.");

    if (
      composer.draft.mentions.some(
        (mention) =>
          mention.kind === "plugin" &&
          mention.pluginId === pluginId &&
          mention.provider === curatedMentionProviderId &&
          mention.id === reference,
      )
    ) {
      finish();

      return;
    }

    composer.insert([{ provider: curatedMentionProviderId, id: reference, label }, " "]);
    finish();
  }

  const reviewDraft = useRef({ draft: composer.draft, key: selectionKey });

  return (
    <div className="sd-page sd-picker">
      {error && (
        <p role="alert" className="sd-notice">
          {error}
        </p>
      )}
      <CuratedBrowser
        presentation="popover"
        loadingInstalled={picker.kind === "loading"}
        initialQuery={initialSkillQuery}
        workspace={context?.canInstall ? context.workspace : null}
        installed={installed}
        chooseInstalled={(source) => {
          void chooseSource(source).catch((cause: unknown) => {
            dispatch({
              type: "action_failed",
              error: cause instanceof Error ? cause.message : "The skill could not be inserted.",
            });
          });
        }}
        chooseCurated={chooseCurated}
        onReviewStart={() => {
          reviewDraft.current = { draft: composer.draft, key: currentKey.current };
        }}
        onInstalled={async (receipt, _entry, review) => {
          const expected = reviewDraft.current;

          if (!unchanged(expected.draft, expected.key)) return;

          installAbort.current?.abort();
          const abort = new AbortController();
          installAbort.current = abort;

          try {
            const inventory = await sdk.skills.list({
              projectId: receipt.projectId,
              environmentId: receipt.environmentId,
              signal: abort.signal,
            });

            if (abort.signal.aborted || !unchanged(expected.draft, expected.key)) return;
            dispatch({ type: "sources_updated", sources: inventory.skills });
            const skill = receipt.pack.skills[0];

            const expectedPath =
              review.scope === "global"
                ? `${review.workspacePath}/${skill?.id}/SKILL.md`
                : `${review.workspacePath}/.omnyo/skills/${skill?.id}/SKILL.md`;

            const source = inventory.skills.find((item) =>
              sameSkillPath(item.filePath, expectedPath),
            );

            if (!source)
              throw new Error(
                "The skill was installed. Refresh Skill Library to choose its exact source.",
              );

            insertInstalled(source, review.useOnceReference);
          } finally {
            if (installAbort.current === abort) installAbort.current = null;
          }
        }}
        close={() => composer.experimental_closePopup()}
      />
    </div>
  );
}
