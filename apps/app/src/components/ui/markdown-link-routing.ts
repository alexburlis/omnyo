import { createContext, type ReactNode } from "react";
import type { WorkspaceOpenTarget } from "@omnyo/host-daemon-contract";
import type { ExperimentalFileOpenOptions } from "@omnyo/plugin-sdk";
import {
  buildAbsoluteFilePath,
  getAbsoluteDirname,
  isAbsoluteFilePathWithinRoot,
  normalizeAbsoluteFilePath,
} from "@/lib/absolute-file-path";
import {
  buildEnvironmentFileContentUrl,
  buildHostFileContentUrl,
  buildThreadHostFileContentUrl,
  buildThreadStorageRawContentUrl,
} from "@/lib/file-content-urls";
import { normalizeExperimentalLiveFileTarget } from "@/lib/live-file-navigation";
import type { MarkdownPreviewLinkHandler } from "./markdown-link.js";
import type {
  MarkdownAbsoluteLocalFileLinkRouting,
  MarkdownPreviewLocalFileLink,
  MarkdownPreviewLocalFileLinkHandler,
  MarkdownRelativeLocalFileLinkRouting,
} from "./markdown-local-file-link.js";

const ROUTE_ROOT = "/__omnyo_markdown_file_root__";

interface MarkdownLocalFileContextMenuAction {
  id: string;
  icon?: ReactNode;
  label: ReactNode;
  onSelect: () => void;
  type?: "action";
}

interface MarkdownLocalFileContextMenuSeparator {
  id: string;
  type: "separator";
}

type MarkdownLocalFileContextMenuLeafItem =
  | MarkdownLocalFileContextMenuAction
  | MarkdownLocalFileContextMenuSeparator;

interface MarkdownLocalFileContextMenuSubmenu {
  id: string;
  icon?: ReactNode;
  items: MarkdownLocalFileContextMenuLeafItem[];
  label: ReactNode;
  type: "submenu";
}

export type MarkdownLocalFileContextMenuItem =
  | MarkdownLocalFileContextMenuLeafItem
  | MarkdownLocalFileContextMenuSubmenu;

type MarkdownLocalFileContextMenuItemsProvider = (
  link: MarkdownPreviewLocalFileLink,
) => MarkdownLocalFileContextMenuItem[] | null;

export const MarkdownLocalFileContextMenuContext =
  createContext<MarkdownLocalFileContextMenuItemsProvider | null>(null);

export const MarkdownLocalFileOpenTargetsContext = createContext<
  readonly WorkspaceOpenTarget[]
>([]);

export interface MarkdownLocalFileLinkRouting {
  absoluteLinks: MarkdownAbsoluteLocalFileLinkRouting;
  onOpenLink: MarkdownPreviewLocalFileLinkHandler;
  relativeLinks?: MarkdownRelativeLocalFileLinkRouting;
}

export interface MarkdownLocalImageRouting {
  absolutePaths: MarkdownAbsoluteLocalFileLinkRouting;
  relativePaths?: MarkdownRelativeLocalFileLinkRouting;
  resolveSrc: (
    image: MarkdownPreviewLocalFileLink,
    sourceKind: "absolute" | "relative",
  ) => string;
}

export interface MarkdownLinkRouting {
  previewThreadId?: string;
  localFile?: MarkdownLocalFileLinkRouting;
  localImage?: MarkdownLocalImageRouting;
  onOpenLink?: MarkdownPreviewLinkHandler;
}

export function buildMarkdownFileImageRouting({
  path,
  rootPath,
  threadId,
  linkRouting,
  resolveRelativeSrc,
}: {
  path: string;
  rootPath: string | null;
  threadId: string | null;
  linkRouting?: MarkdownLinkRouting;
  resolveRelativeSrc: (
    rootRelativePath: string,
    absolutePath: string,
  ) => string;
}): MarkdownLinkRouting | undefined {
  if (linkRouting?.localImage !== undefined) return linkRouting;
  const root = normalizeAbsoluteFilePath({ path: rootPath ?? ROUTE_ROOT });

  if (root === null) return linkRouting;

  const filePath = buildAbsoluteFilePath({
    path: rootPath === null ? path.replace(/^\/+/, "") : path,
    rootPath: root,
  });

  return {
    ...linkRouting,
    localImage: {
      absolutePaths:
        threadId === null
          ? { kind: "contained", rootPath: root }
          : { kind: "trusted-host" },
      relativePaths: {
        baseDir: getAbsoluteDirname({ path: filePath }),
        rootPath: root,
      },
      resolveSrc: (image, sourceKind) => {
        if (sourceKind === "absolute" && threadId !== null) {
          return buildThreadHostFileContentUrl(threadId, image.path);
        }

        return resolveRelativeSrc(
          image.path.slice(root === "/" ? 1 : root.length + 1),
          image.path,
        );
      },
    },
  };
}

export function buildMarkdownHostFileImageRouting({
  path,
  rootPath,
  hostId,
}: {
  path: string;
  rootPath: string;
  hostId: string | null;
}): MarkdownLinkRouting | undefined {
  if (hostId === null) return undefined;

  return buildMarkdownFileImageRouting({
    path,
    rootPath,
    threadId: null,
    resolveRelativeSrc: (_relativePath, absolutePath) =>
      buildHostFileContentUrl(hostId, absolutePath),
  });
}

export function buildMarkdownMessageLinkRouting({
  onOpenLink,
  onOpenLocalFileLink,
  threadId,
  workspaceRootPath,
}: {
  onOpenLink?: MarkdownPreviewLinkHandler;
  onOpenLocalFileLink?: MarkdownPreviewLocalFileLinkHandler;
  threadId?: string;
  workspaceRootPath?: string;
}): MarkdownLinkRouting | undefined {
  if (
    onOpenLink === undefined &&
    onOpenLocalFileLink === undefined &&
    threadId === undefined
  ) {
    return undefined;
  }

  const routing: MarkdownLinkRouting = {};

  if (onOpenLink !== undefined) {
    routing.onOpenLink = onOpenLink;
  }

  if (threadId !== undefined) {
    routing.previewThreadId = threadId;
    routing.localImage = {
      absolutePaths: { kind: "trusted-host" },
      resolveSrc: ({ path }) => buildThreadHostFileContentUrl(threadId, path),
      ...(workspaceRootPath === undefined
        ? {}
        : {
            relativePaths: {
              baseDir: workspaceRootPath,
              rootPath: workspaceRootPath,
            },
          }),
    };
  }

  if (onOpenLocalFileLink !== undefined) {
    const localFile: MarkdownLocalFileLinkRouting = {
      absoluteLinks: { kind: "trusted-host" },
      onOpenLink: onOpenLocalFileLink,
    };

    if (workspaceRootPath !== undefined) {
      localFile.relativeLinks = {
        baseDir: workspaceRootPath,
        rootPath: workspaceRootPath,
      };
    }

    routing.localFile = localFile;
  }

  return routing;
}

export function buildMarkdownDocumentLinkRouting({
  document,
  messageRouting,
  openFilePreview,
}: {
  document: unknown;
  messageRouting: MarkdownLinkRouting;
  openFilePreview: (intent: ExperimentalFileOpenOptions) => boolean;
}): MarkdownLinkRouting {
  if (typeof document !== "object" || document === null) return {};

  if (
    !("target" in document) ||
    !("rootPath" in document) ||
    !("threadId" in document)
  ) {
    return {};
  }

  const target = normalizeExperimentalLiveFileTarget(document.target);

  if (
    target === null ||
    target.kind === "host" ||
    typeof document.rootPath !== "string" ||
    typeof document.threadId !== "string" ||
    !document.threadId.trim() ||
    (target.kind === "thread-storage" && target.threadId !== document.threadId)
  ) {
    return {};
  }

  const rootPath = normalizeAbsoluteFilePath({ path: document.rootPath });

  if (rootPath === null) return {};
  const threadId = document.threadId;

  const routing = buildMarkdownFileImageRouting({
    path: buildAbsoluteFilePath({ path: target.path, rootPath }),
    rootPath,
    threadId,
    resolveRelativeSrc: (path) =>
      target.kind === "workspace"
        ? buildEnvironmentFileContentUrl(
            target.environmentId,
            { kind: "working-tree" },
            path,
          )
        : buildThreadStorageRawContentUrl(threadId, path),
  });

  return {
    ...routing,
    onOpenLink: messageRouting.onOpenLink,
    localFile: {
      absoluteLinks: { kind: "trusted-host" },
      relativeLinks: routing?.localImage?.relativePaths,
      onOpenLink: (link) => {
        if (
          link.kind === "directory" ||
          !isAbsoluteFilePathWithinRoot({ candidatePath: link.path, rootPath })
        ) {
          return messageRouting.localFile?.onOpenLink(link) ?? false;
        }

        return openFilePreview({
          target: {
            ...target,
            path: link.path.slice(rootPath === "/" ? 1 : rootPath.length + 1),
          },
          location:
            link.lineRange === null
              ? null
              : {
                  kind: "range",
                  startLine: link.lineRange.startLineNumber,
                  endLine: link.lineRange.endLineNumber,
                },
        });
      },
    },
  };
}
