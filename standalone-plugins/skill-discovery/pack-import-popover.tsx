import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { usePortalScopeProps } from "@omnyo/shared-ui/lib/portal-scope";
import { useBrowserDimmingModal } from "@omnyo/shared-ui/hooks/use-browser-dimming-modal";
import { z } from "zod";
import {
  experimental_useAppContext,
  experimental_useAppNavigate,
  experimental_usePluginId,
  useSdk,
  type experimental_PluginBrowserSdk,
} from "@omnyo/plugin-sdk/app";
import type { InstalledSource } from "./library-view";
import { PackExplorer, type PackInput } from "./pack-explorer";
import type { SkillWorkspaceState } from "./use-skill-workspace";

type Project = Awaited<ReturnType<experimental_PluginBrowserSdk["projects"]["list"]>>[number];

type DesktopSkillPackImportLink = {
  kind: "import" | "source";
  slug: string;
  digest: string;
};

type ActivePackImport = {
  requestSeq: number;
  source: PackInput;
  key: string;
};

declare global {
  interface Window {
    omnyoDesktop?: {
      onOpenSkillPackImport?: (listener: (link: DesktopSkillPackImportLink) => void) => () => void;
    };
  }
}

export const openCollectionEvent = "skill-discovery:open-collection";

export const openCollectionDetailSchema = z.object({
  projectId: z.string().min(1),
  environmentId: z.string().min(1).nullable(),
  collectionId: z.string().min(1),
});

const storedPreferencesSchema = z.object({
  section: z.unknown().optional(),
  expanded: z.array(z.string()).optional(),
  rowKey: z.string().nullable().optional(),
  provider: z.string().optional(),
  draft: z.array(z.unknown()).optional(),
});

export function desktopSkillPackSource(link: DesktopSkillPackImportLink): PackInput {
  if (link.kind === "import") {
    return { kind: "published", slug: link.slug, digest: link.digest };
  }

  return { kind: "marketplace", slug: link.slug, digest: link.digest };
}

function packSourceKey(source: PackInput, requestSeq: number): string {
  if (source.kind === "published" || source.kind === "marketplace") {
    return `${requestSeq}:${source.kind}:${source.slug}:${source.digest}`;
  }

  if (source.kind === "markdown") {
    return `${requestSeq}:markdown:${source.filename}`;
  }

  return `${requestSeq}:local`;
}

function persistSelectedCollection(args: {
  pluginId: string;
  projectId: string;
  environmentId: string | null;
  collectionId: string;
}): void {
  const { pluginId, projectId, environmentId, collectionId } = args;
  const workspaceKey = `${pluginId}:workspace`;
  const targetKey = JSON.stringify([projectId, environmentId]);
  const targetStorageKey = `${pluginId}:library:${targetKey}`;

  let existingExpanded: string[] = [];
  let existingProvider = "";
  let existingDraft: unknown[] = [];

  try {
    const raw = window.localStorage.getItem(targetStorageKey);

    if (raw !== null) {
      const parsed = storedPreferencesSchema.safeParse(JSON.parse(raw));

      if (parsed.success) {
        existingExpanded = parsed.data.expanded ?? [];
        existingProvider = parsed.data.provider ?? "";
        existingDraft = parsed.data.draft ?? [];
      }
    }

    window.localStorage.setItem(workspaceKey, JSON.stringify({ projectId, environmentId }));
    window.localStorage.setItem(
      targetStorageKey,
      JSON.stringify({
        section: { kind: "collection", id: collectionId },
        expanded: existingExpanded,
        rowKey: null,
        provider: existingProvider,
        draft: existingDraft,
      }),
    );
  } catch {
    console.warn("Could not save Skills collection selection.");
  }
}

function useOverlayPackWorkspace(active: boolean): SkillWorkspaceState {
  const sdk = useSdk();
  const context = experimental_useAppContext();
  const [projectList, setProjectList] = useState<Project[]>([]);
  const [projectsStatus, setProjectsStatus] = useState<"loading" | "loaded" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const hasLoadedRef = useRef(false);

  const loadProjects = useCallback(
    (signal: AbortSignal, silent: boolean) => {
      if (!silent) {
        setProjectsStatus("loading");
        setError(null);
      }

      void sdk.projects
        .list({ includePersonal: true, signal })
        .then((value) => {
          if (signal.aborted) return;
          hasLoadedRef.current = true;
          setProjectList(value);
          setProjectsStatus("loaded");
          setError(null);
        })
        .catch((cause) => {
          if (signal.aborted || hasLoadedRef.current) return;
          setProjectsStatus("error");
          setError(cause instanceof Error ? cause.message : "The request failed. Try again.");
        });
    },
    [sdk],
  );

  useEffect(() => {
    const controller = new AbortController();
    loadProjects(controller.signal, hasLoadedRef.current);

    return () => controller.abort();
  }, [loadProjects, refresh]);

  useEffect(() => {
    if (!active) return;

    const controller = new AbortController();
    loadProjects(controller.signal, hasLoadedRef.current);

    return () => controller.abort();
  }, [active, loadProjects]);

  const activeProject = useMemo(
    () => projectList.find((candidate) => candidate.id === context.projectId),
    [context.projectId, projectList],
  );

  const personalProject = useMemo(
    () => projectList.find((candidate) => candidate.kind === "personal"),
    [projectList],
  );

  const workspaceProject = activeProject ?? personalProject;
  const workspaceProjectId = workspaceProject?.id ?? context.projectId ?? null;
  const workspaceKey = JSON.stringify([workspaceProjectId, null]);

  return useMemo<SkillWorkspaceState>(() => {
    const emptySources: InstalledSource[] = [];

    return {
      key: workspaceKey,
      workspace: { projectId: workspaceProjectId, environmentId: null },
      setWorkspace: () => {},
      project: workspaceProject,
      projectList,
      environmentList: [],
      hostId: workspaceProject?.sources.find((candidate) => candidate.isDefault)?.hostId,
      rootPath: workspaceProject?.sources.find((candidate) => candidate.isDefault)?.path ?? null,
      projectsStatus,
      inventory: { key: workspaceKey, status: "loaded", value: emptySources },
      sources: emptySources,
      error,
      loading: projectsStatus === "loading",
      reload: () => setRefresh((value) => value + 1),
    };
  }, [error, projectList, projectsStatus, workspaceKey, workspaceProject, workspaceProjectId]);
}

export function SkillPackImportOverlay() {
  const pluginId = experimental_usePluginId();
  const navigate = experimental_useAppNavigate();
  const scopeProps = usePortalScopeProps();
  const requestSeqRef = useRef(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const [activeImport, setActiveImport] = useState<ActivePackImport | null>(null);
  const [installBusy, setInstallBusy] = useState(false);

  const isOpen = activeImport !== null;
  const workspaceState = useOverlayPackWorkspace(isOpen);

  useBrowserDimmingModal(isOpen);

  const restorePreviousFocus = useCallback(() => {
    const target = previousFocusRef.current;
    previousFocusRef.current = null;

    if (target?.isConnected) {
      target.focus();
    }
  }, []);

  const closeModal = useCallback(() => {
    setInstallBusy(false);
    setActiveImport(null);
  }, []);

  useEffect(() => {
    const desktop = window.omnyoDesktop;

    if (!desktop?.onOpenSkillPackImport) return;

    return desktop.onOpenSkillPackImport((link) => {
      if (previousFocusRef.current === null && document.activeElement instanceof HTMLElement) {
        previousFocusRef.current = document.activeElement;
      }

      const nextSeq = ++requestSeqRef.current;
      const source = desktopSkillPackSource(link);
      setInstallBusy(false);
      setActiveImport({
        requestSeq: nextSeq,
        source,
        key: packSourceKey(source, nextSeq),
      });
    });
  }, []);

  useEffect(() => {
    if (!isOpen) return;

    const frame = requestAnimationFrame(() => {
      const heading = dialogRef.current?.querySelector<HTMLElement>("[data-sd-heading]");

      if (heading) {
        heading.focus();
      }
    });

    return () => cancelAnimationFrame(frame);
  }, [activeImport?.key, isOpen]);

  if (!activeImport || typeof document === "undefined") return null;

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !installBusy) closeModal();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay {...scopeProps} className="sd-modal-backdrop" />
        <Dialog.Content
          {...scopeProps}
          ref={dialogRef}
          aria-modal="true"
          aria-describedby={undefined}
          className="sd-modal-dialog"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            restorePreviousFocus();
          }}
          onEscapeKeyDown={(event) => {
            if (installBusy) event.preventDefault();
          }}
          onPointerDownOutside={(event) => {
            if (installBusy) event.preventDefault();
          }}
        >
          <PackExplorer
            key={activeImport.key}
            source={activeImport.source}
            invalidLink={false}
            presentation="modal"
            state={workspaceState}
            onCancel={closeModal}
            onChooseFile={() => {}}
            onInstallBusy={setInstallBusy}
            onOpenCollection={(receipt) => {
              persistSelectedCollection({
                pluginId,
                projectId: receipt.projectId,
                environmentId: receipt.environmentId,
                collectionId: receipt.collectionId,
              });
              window.dispatchEvent(
                new window.CustomEvent(openCollectionEvent, {
                  detail: {
                    projectId: receipt.projectId,
                    environmentId: receipt.environmentId,
                    collectionId: receipt.collectionId,
                  },
                }),
              );
              closeModal();
              navigate.toPluginPanel("browse");
            }}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
