import {
  createContext,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { Code, Root } from "mdast";
import type {} from "mdast-util-to-hast";
import type {
  ExperimentalCodeFenceRendererProps,
  ExperimentalCodeFenceStatus,
} from "@omnyo/plugin-sdk";
import { Skeleton } from "@omnyo/shared-ui/skeleton";
import { visit } from "unist-util-visit";
import { z } from "zod";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount.js";
import { PluginThreadPanelNavigationProvider } from "@/components/plugin/plugin-thread-panel-navigation.js";
import { createLastKnownCache } from "@/lib/last-known-cache.js";
import {
  usePluginFrontendLoadFailed,
  usePluginFrontendLoadingDeadlineReached,
  usePluginFrontendsSettledOnce,
} from "@/lib/plugin-frontend-boot-state.js";
import { usePluginDisplayName } from "@/lib/plugin-logos.js";
import { resolveCodeFenceRendererRegistry } from "@/lib/plugin-slot-resolvers.js";
import type { PluginCodeFenceRendererSlot } from "@/lib/plugin-slots.js";
import { observeSharedResize } from "@/lib/shared-resize-observer.js";
import {
  measureCodeFenceBox,
  recallCodeFenceBox,
  rememberCodeFenceBox,
  type CodeFenceBox,
} from "./code-fence-box-memory.js";
import type { MarkdownMessageDirectiveOpenThreadPanel } from "./markdown-message-directives.js";
import {
  closesAnyIndentMarkdownFence,
  parseMarkdownFenceStart,
} from "./markdown-prompt-blockquote-boundaries.js";

const CODE_FENCE_OFFSET_PROPERTY = "dataCodeFenceOffset";

const CODE_FENCE_CLOSED_PROPERTY = "dataCodeFenceClosed";

const MARKDOWN_CONTAINER_PREFIX_PATTERN = /^[ \t>]*/u;

const CODE_FENCE_BOX_SETTLE_MS = 500;

export interface RememberedCodeFenceRenderer {
  pluginId: string;
  id: string;
}

export interface CodeFenceLanguageLookup {
  readonly size: number;
  has(language: string): boolean;
}

export type CodeFenceRendererRegistry = ReadonlyMap<
  string,
  PluginCodeFenceRendererSlot
>;

const rememberedCodeFenceCache = createLastKnownCache({
  prefix: "omnyo.code-fence-resolved",
  version: "1",
  schema: z.record(
    z.string(),
    z.object({ pluginId: z.string().min(1), id: z.string().min(1) }),
  ),
});

const REMEMBERED_CODE_FENCE_KEY = rememberedCodeFenceCache.key();

let lastWrittenWinnersJson: string | null = null;

function readRememberedCodeFenceRenderers(): Readonly<
  Record<string, RememberedCodeFenceRenderer>
> {
  return rememberedCodeFenceCache.read(REMEMBERED_CODE_FENCE_KEY) ?? {};
}

function writeRememberedCodeFenceRenderers(
  winners: Readonly<Record<string, RememberedCodeFenceRenderer>>,
): void {
  const serialized = JSON.stringify(winners);

  if (serialized === lastWrittenWinnersJson) return;

  lastWrittenWinnersJson = serialized;
  rememberedCodeFenceCache.write(REMEMBERED_CODE_FENCE_KEY, winners);
}

/** Extracts the minimal plugin identity per claimed code fence language for caching. */
export function codeFenceRendererWinners(
  registry: CodeFenceRendererRegistry,
): Record<string, RememberedCodeFenceRenderer> {
  const winners: Record<string, RememberedCodeFenceRenderer> = {};

  for (const [language, slot] of registry) {
    winners[language] = { pluginId: slot.pluginId, id: slot.id };
  }

  return winners;
}

export interface CodeFenceElementProps {
  "data-code-fence-offset"?: string;
  "data-code-fence-closed"?: string;
}

interface RemarkCodeFenceRenderersFile {
  value: unknown;
}

export function buildCodeFenceRendererRegistry(
  slots: readonly PluginCodeFenceRendererSlot[],
  options?: { warn?: (message: string) => void },
): CodeFenceRendererRegistry {
  const warn = options?.warn ?? ((message: string) => console.warn(message));
  const registry = new Map<string, PluginCodeFenceRendererSlot>();

  for (const [language, resolved] of resolveCodeFenceRendererRegistry(slots)) {
    if (resolved.status === "collision") {
      warn(
        `[plugin] code fence language "${language}" claimed by multiple plugins (${resolved.pluginIds.join(", ")}); rendering Omnyo's code block`,
      );
      continue;
    }

    registry.set(language, resolved.slot);
  }

  return registry;
}

function isClosedCodeFence(node: Code, markdownSource: string): boolean {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;

  if (start === undefined || end === undefined) {
    return false;
  }

  const lines = markdownSource.slice(start, end).split("\n");
  const fence = parseMarkdownFenceStart(lines[0] ?? "");
  const closingLine = lines.at(-1);

  if (fence === null || lines.length < 2 || closingLine === undefined) {
    return false;
  }

  return (
    closesAnyIndentMarkdownFence(
      closingLine.replace(MARKDOWN_CONTAINER_PREFIX_PATTERN, ""),
      fence,
    ) &&
    (node.value === "" || node.value.split("\n").length === lines.length - 2)
  );
}

export function remarkCodeFenceRenderers(args: {
  registry: CodeFenceLanguageLookup;
  sourceOffset: number;
}) {
  const { registry, sourceOffset } = args;

  return (tree: Root, file: RemarkCodeFenceRenderersFile): void => {
    const markdownSource =
      typeof file.value === "string" ? file.value : String(file.value ?? "");

    visit(tree, "code", (node) => {
      const language = node.lang?.toLowerCase();
      const offset = node.position?.start.offset;

      if (
        language === undefined ||
        offset === undefined ||
        !registry.has(language)
      ) {
        return;
      }

      node.data ??= {};
      node.data.hProperties = {
        ...node.data.hProperties,
        [CODE_FENCE_OFFSET_PROPERTY]: String(sourceOffset + offset),
        [CODE_FENCE_CLOSED_PROPERTY]: String(
          isClosedCodeFence(node, markdownSource),
        ),
      };
    });
  };
}

interface CodeFenceBlock {
  closed: boolean;
  code: string;
  language: string;
  original: ReactNode;
}

interface CodeFenceEntry {
  block: CodeFenceBlock | null;
  container: HTMLDivElement;
  offset: number;
  placeholder: HTMLElement | null;
}

interface CodeFenceHost {
  languages: CodeFenceLanguageLookup;
  attach: (offset: number, placeholder: HTMLElement) => void;
  detach: (offset: number, placeholder: HTMLElement) => void;
  update: (offset: number, block: CodeFenceBlock) => void;
}

const CodeFenceHostContext = createContext<CodeFenceHost | null>(null);

const CodeFenceOriginalContext = createContext<ReactNode>(null);

function CodeFenceOriginal() {
  return <>{useContext(CodeFenceOriginalContext)}</>;
}

function placeCodeFenceContainer(
  parent: HTMLElement,
  container: HTMLDivElement,
): void {
  if (container.parentNode === parent) {
    return;
  }

  if (
    container.isConnected &&
    parent.isConnected &&
    typeof parent.moveBefore === "function"
  ) {
    try {
      parent.moveBefore(container, null);

      return;
    } catch {
      parent.appendChild(container);

      return;
    }
  }

  parent.appendChild(container);
}

export function useCodeFenceLanguages(): CodeFenceLanguageLookup | null {
  const languages = useContext(CodeFenceHostContext)?.languages;

  return languages === undefined || languages.size === 0 ? null : languages;
}

const RememberedCodeFenceRenderersContext = createContext<
  Readonly<Record<string, RememberedCodeFenceRenderer>>
>({});

interface CodeFenceRendererHostProps {
  children: ReactNode;
  message: ExperimentalCodeFenceRendererProps["message"];
  openThreadPanel: MarkdownMessageDirectiveOpenThreadPanel | null;
  registry: CodeFenceRendererRegistry;
  remembered?: Readonly<Record<string, RememberedCodeFenceRenderer>>;
  streaming: boolean;
}

export function CodeFenceRendererHost({
  children,
  message,
  openThreadPanel,
  registry,
  remembered,
  streaming,
}: CodeFenceRendererHostProps) {
  const [entries] = useState(() => new Map<number, CodeFenceEntry>());
  const parkingRef = useRef<HTMLDivElement>(null);
  const [, rerender] = useReducer((revision: number) => revision + 1, 0);
  const contextRemembered = useContext(RememberedCodeFenceRenderersContext);
  const effectiveRemembered = remembered ?? contextRemembered;
  const settledOnce = usePluginFrontendsSettledOnce();
  const loadingDeadlineReached = usePluginFrontendLoadingDeadlineReached();

  const languageSignature = [
    ...new Set([...registry.keys(), ...Object.keys(effectiveRemembered)]),
  ]
    .sort()
    .join("\n");

  const languages = useMemo<CodeFenceLanguageLookup>(
    () =>
      new Set(languageSignature === "" ? [] : languageSignature.split("\n")),
    [languageSignature],
  );

  const host = useMemo(
    (): CodeFenceHost => ({
      languages,
      attach(offset, placeholder) {
        let entry = entries.get(offset);

        if (entry === undefined) {
          entry = {
            block: null,
            container: document.createElement("div"),
            offset,
            placeholder,
          };
          entries.set(offset, entry);
        } else {
          entry.placeholder = placeholder;
        }

        placeCodeFenceContainer(placeholder, entry.container);
      },
      detach(offset, placeholder) {
        const entry = entries.get(offset);

        if (entry === undefined || entry.placeholder !== placeholder) {
          return;
        }

        entry.placeholder = null;

        if (parkingRef.current !== null) {
          placeCodeFenceContainer(parkingRef.current, entry.container);
        }

        queueMicrotask(() => {
          if (entry.placeholder !== null || entries.get(offset) !== entry) {
            return;
          }

          entry.container.remove();
          entries.delete(offset);
          rerender();
        });
      },
      update(offset, block) {
        const entry = entries.get(offset);

        if (entry === undefined) {
          return;
        }

        const previous = entry.block;
        entry.block = block;

        if (
          previous === null ||
          previous.code !== block.code ||
          previous.closed !== block.closed ||
          previous.language !== block.language
        ) {
          rerender();
        }
      },
    }),
    [entries, languages],
  );

  const ordered = [...entries.values()].sort(
    (left, right) => left.offset - right.offset,
  );

  const ordinals = new Map<string, number>();
  const mounts: ReactNode[] = [];

  for (const entry of ordered) {
    const { block } = entry;

    if (block === null) {
      continue;
    }

    const index = ordinals.get(block.language) ?? 0;
    ordinals.set(block.language, index + 1);
    const slot = registry.get(block.language);
    const awaited = effectiveRemembered[block.language];
    mounts.push(
      createPortal(
        <CodeFenceOriginalContext.Provider value={block.original}>
          {slot !== undefined ? (
            <>
              <CodeFenceMount
                code={block.code}
                index={index}
                language={block.language}
                message={message}
                openThreadPanel={openThreadPanel}
                slot={slot}
                status={
                  block.closed ? "closed" : streaming ? "streaming" : "unclosed"
                }
              />
              {block.closed && !streaming ? (
                <CodeFenceBoxRecorder
                  container={entry.container}
                  messageId={message.id}
                  offset={entry.offset}
                />
              ) : null}
            </>
          ) : awaited !== undefined ? (
            !settledOnce && !loadingDeadlineReached ? (
              <CodeFenceReservedBox
                container={entry.container}
                messageId={message.id}
                offset={entry.offset}
              />
            ) : (
              <CodeFenceWaiting pluginId={awaited.pluginId} />
            )
          ) : (
            <CodeFenceOriginal />
          )}
        </CodeFenceOriginalContext.Provider>,
        entry.container,
        String(entry.offset),
      ),
    );
  }

  return (
    <CodeFenceHostContext.Provider value={host}>
      {children}
      {mounts.length === 0 ? null : (
        <div ref={parkingRef} hidden data-code-fence-parking="" />
      )}
      {mounts}
    </CodeFenceHostContext.Provider>
  );
}

interface CodeFenceBoxProps {
  container: HTMLDivElement;
  messageId: string;
  offset: number;
}

function useContainerWidth(container: HTMLDivElement): number | null {
  const [width, setWidth] = useState<number | null>(null);

  useLayoutEffect(() => {
    setWidth(container.getBoundingClientRect().width);

    return observeSharedResize(container, {
      read: () => container.getBoundingClientRect().width,
      write: (next) => setWidth(next),
    });
  }, [container]);

  return width;
}

function CodeFenceReservedBox({
  container,
  messageId,
  offset,
}: CodeFenceBoxProps) {
  const width = useContainerWidth(container);

  const box =
    width === null ? null : recallCodeFenceBox(messageId, offset, width);

  if (box === null) {
    return <CodeFenceOriginal />;
  }

  return (
    <div
      data-code-fence-reserved=""
      style={{
        height: box.height,
        marginTop: box.marginTop,
        marginBottom: box.marginBottom,
      }}
    >
      <Skeleton className="size-full rounded-2xl" />
    </div>
  );
}

function CodeFenceWaiting({ pluginId }: { pluginId: string }) {
  const settledOnce = usePluginFrontendsSettledOnce();
  const loadFailed = usePluginFrontendLoadFailed();
  const pluginName = usePluginDisplayName(pluginId);

  if (settledOnce && !loadFailed) {
    return <CodeFenceOriginal />;
  }

  return (
    <div data-code-fence-waiting="">
      <CodeFenceOriginal />
      <p role="status" className="-mt-1 mb-3 text-xs text-muted-foreground">
        {settledOnce
          ? `${pluginName} didn't load.`
          : `Waiting for ${pluginName} to load.`}
      </p>
    </div>
  );
}

function CodeFenceBoxRecorder({
  container,
  messageId,
  offset,
}: CodeFenceBoxProps) {
  useEffect(() => {
    let settling: CodeFenceBox | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const save = () => {
      clearTimeout(timer);

      if (settling === null) return;

      rememberCodeFenceBox(messageId, offset, settling);
      settling = null;
    };

    const stop = observeSharedResize(container, {
      read: () =>
        container.parentElement === null
          ? null
          : measureCodeFenceBox(container.parentElement),
      write: (box) => {
        if (box === null) return;

        settling = box;
        clearTimeout(timer);
        timer = setTimeout(save, CODE_FENCE_BOX_SETTLE_MS);
      },
    });

    return () => {
      stop();
      save();
    };
  }, [container, messageId, offset]);

  return null;
}

interface CodeFenceMountProps {
  code: string;
  index: number;
  language: string;
  message: ExperimentalCodeFenceRendererProps["message"];
  openThreadPanel: MarkdownMessageDirectiveOpenThreadPanel | null;
  slot: PluginCodeFenceRendererSlot;
  status: ExperimentalCodeFenceStatus;
}

const CodeFenceMount = memo(function CodeFenceMount({
  code,
  index,
  language,
  message,
  openThreadPanel,
  slot,
  status,
}: CodeFenceMountProps) {
  const Component = slot.component;

  const element = (
    <Component
      code={code}
      language={language}
      status={status}
      index={index}
      message={message}
      Original={CodeFenceOriginal}
    />
  );

  return (
    <PluginSlotMount
      key={`${slot.pluginId}/${slot.id}/${slot.generation}`}
      pluginId={slot.pluginId}
      slotKind="codeFenceRenderer"
      slotId={slot.id}
      instanceId={`${message.id}#${language}#${index}`}
      crashResetKey={`${status}\n${code}`}
      crashFallback={<CodeFenceOriginal />}
    >
      {openThreadPanel === null ? (
        element
      ) : (
        <PluginThreadPanelNavigationProvider openThreadPanel={openThreadPanel}>
          {element}
        </PluginThreadPanelNavigationProvider>
      )}
    </PluginSlotMount>
  );
});

interface CodeFencePlaceholderProps {
  closed: boolean;
  code: string;
  language: string;
  offset: number;
  original: ReactNode;
}

export function CodeFencePlaceholder({
  closed,
  code,
  language,
  offset,
  original,
}: CodeFencePlaceholderProps) {
  const host = useContext(CodeFenceHostContext);
  const elementRef = useRef<HTMLDivElement>(null);
  const claimed = host !== null && host.languages.has(language);

  useLayoutEffect(() => {
    const element = elementRef.current;

    if (host === null || !claimed || element === null) {
      return;
    }

    host.attach(offset, element);

    return () => {
      host.detach(offset, element);
    };
  }, [host, claimed, offset]);

  useLayoutEffect(() => {
    if (host !== null && claimed) {
      host.update(offset, { closed, code, language, original });
    }
  });

  if (!claimed) {
    return original;
  }

  return <div ref={elementRef} data-code-fence-placeholder="" />;
}

const CodeFenceRendererRegistryContext =
  createContext<CodeFenceRendererRegistry | null>(null);

export function CodeFenceRendererRegistryProvider({
  registry,
  remembered,
  children,
}: {
  registry: CodeFenceRendererRegistry;
  remembered?: Readonly<Record<string, RememberedCodeFenceRenderer>>;
  children: ReactNode;
}) {
  const settledOnce = usePluginFrontendsSettledOnce();
  const loadFailed = usePluginFrontendLoadFailed();
  const [storedRemembered] = useState(() => readRememberedCodeFenceRenderers());

  useEffect(() => {
    if (remembered === undefined && settledOnce && !loadFailed) {
      writeRememberedCodeFenceRenderers(codeFenceRendererWinners(registry));
    }
  }, [loadFailed, registry, remembered, settledOnce]);

  return (
    <CodeFenceRendererRegistryContext.Provider value={registry}>
      <RememberedCodeFenceRenderersContext.Provider
        value={remembered ?? storedRemembered}
      >
        {children}
      </RememberedCodeFenceRenderersContext.Provider>
    </CodeFenceRendererRegistryContext.Provider>
  );
}

/** Clears the cached last-written winners snapshot for tests. */
export function resetRememberedCodeFenceRenderersForTest(): void {
  lastWrittenWinnersJson = null;
  rememberedCodeFenceCache.clear();
}

export function useCodeFenceRendererRegistry(): CodeFenceRendererRegistry | null {
  return useContext(CodeFenceRendererRegistryContext);
}
