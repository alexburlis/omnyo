import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type FocusEvent,
} from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Icon, type BuiltinIconName } from "@omnyo/shared-ui/icon";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@omnyo/shared-ui/popover";
import { MessageRepositoriesContext } from "@/components/thread/thread-title-mention-context";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { useInterfaceOption } from "@/lib/interface-detail";
import { useInAppBrowserOpener } from "@/lib/url-open-routing";
import {
  classifyOpenIntent,
  useOptionalRouteNavigation,
} from "./app-route-anchor";
import { useHoverPopover } from "./hooks/use-hover-popover";
import {
  repositoryIndex,
  repositoryIdentity,
  type ReferenceKind,
} from "./message-references";

export const referenceTypes = {
  pr: ["Pull request", "GitPullRequest"],
  branch: ["Branch", "GitBranch"],
  commit: ["Commit", "GitCommit"],
  repo: ["Repository", "Github"],
  date: ["Date", "Calendar"],
  file: ["File", "FileText"],
  folder: ["Folder", "FolderOpen"],
  thread: ["Chat", "ChildThread"],
} satisfies Record<ReferenceKind, [string, BuiltinIconName]>;

interface Target {
  kind: ReferenceKind;
  value: string;
  detail?: string;
  beside?: () => boolean;
}

interface ActiveTarget extends Target {
  element: HTMLElement;
  href: string | null;
}

function isCurrent(target: ActiveTarget) {
  return (
    target.element.isConnected &&
    target.element.getAttribute("href") === target.href &&
    target.element.dataset.referenceValue === target.value
  );
}

function useReferences(projectId?: string) {
  const repositories = useContext(MessageRepositoriesContext);
  const names = useMemo(() => repositoryIndex(repositories), [repositories]);
  const current = projectId ? repositories.get(projectId) : undefined;
  const detailed = useInterfaceOption("referenceDetails");
  const browser = useInAppBrowserOpener();
  const navigation = useOptionalRouteNavigation();
  const [active, setActive] = useState<ActiveTarget | null>(null);
  const menu = useRef<HTMLDivElement>(null);

  const { triggerHoverProps, contentHoverProps, open, handleOpenChange } =
    useHoverPopover();

  const close = useCallback(() => {
    handleOpenChange(false);
    setActive(null);
  }, [handleOpenChange]);

  const scope = useMemo(
    () => ({
      detailed,
      repository: (name?: string) =>
        name === undefined
          ? (current ?? null)
          : name.includes("/")
            ? repositoryIdentity(name)
            : (names.get(name.toLowerCase()) ?? null),
      browser,
      split: navigation?.openInSplit,
      trigger(target: Target) {
        function select(element: HTMLElement) {
          setActive({ ...target, element, href: element.getAttribute("href") });
        }

        return {
          "data-message-reference": target.kind,
          "data-reference-value": target.value,
          "aria-description":
            referenceTypes[target.kind][0] + ". Press Down Arrow for details.",
          onPointerEnter(event: PointerEvent<HTMLElement>) {
            if (event.pointerType === "touch") return;
            select(event.currentTarget);
            triggerHoverProps.onPointerEnter();
          },
          onPointerLeave: triggerHoverProps.onPointerLeave,
          onFocus(event: FocusEvent<HTMLElement>) {
            if (!event.currentTarget.matches(":focus-visible")) return;
            select(event.currentTarget);
            triggerHoverProps.onFocus();
          },
          onBlur: triggerHoverProps.onBlur,
          onKeyDown(event: KeyboardEvent<HTMLElement>) {
            if (
              event.key !== "ArrowDown" &&
              !(
                event.key === "Enter" &&
                !event.currentTarget.hasAttribute("href")
              )
            )
              return;
            event.preventDefault();
            event.stopPropagation();
            select(event.currentTarget);
            handleOpenChange(true);
            requestAnimationFrame(() =>
              menu.current?.querySelector("button")?.focus(),
            );
          },
          onMouseDown(event: MouseEvent<HTMLElement>) {
            if (event.button === 1 && target.beside) event.preventDefault();
          },
          onAuxClick(event: MouseEvent<HTMLElement>) {
            if (
              event.button === 1 &&
              !event.defaultPrevented &&
              target.beside?.()
            ) {
              event.preventDefault();
              close();
            }
          },
          onClickCapture(event: MouseEvent<HTMLElement>) {
            if (event.currentTarget.hasAttribute("href")) {
              if (
                !event.defaultPrevented &&
                classifyOpenIntent(event) === "beside" &&
                target.kind !== "thread" &&
                target.beside?.()
              )
                event.preventDefault();
              close();

              return;
            }

            select(event.currentTarget);
            handleOpenChange(true);
          },
          onContextMenuCapture: close,
        };
      },
    }),
    [
      browser,
      close,
      current,
      detailed,
      handleOpenChange,
      names,
      navigation?.openInSplit,
      triggerHoverProps,
    ],
  );

  return { scope, active, menu, open, contentHoverProps, close };
}

export const ReferenceContext = createContext<
  ReturnType<typeof useReferences>["scope"] | null
>(null);

export function MessageReferences({
  projectId,
  children,
}: {
  projectId?: string;
  children: ReactNode;
}) {
  const { scope, active, menu, open, contentHoverProps, close } =
    useReferences(projectId);

  useEffect(() => {
    if (!open || !active) return;

    if (!isCurrent(active)) {
      close();

      return;
    }

    const anchor = active.element;

    const visibility =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver((entries) => {
            if (entries.some((entry) => !entry.isIntersecting)) close();
          });

    visibility?.observe(anchor);

    const changes = new MutationObserver(() => {
      if (!isCurrent(active)) close();
    });

    changes.observe(anchor, {
      attributes: true,
      attributeFilter: ["href", "data-reference-value"],
    });

    return () => {
      visibility?.disconnect();
      changes.disconnect();
    };
  }, [active, open, close]);

  return (
    <ReferenceContext.Provider value={scope}>
      {children}
      {active && open ? (
        <Popover
          open
          onOpenChange={(next) => {
            if (!next) close();
          }}
        >
          <PopoverAnchor virtualRef={{ current: active.element }} />
          <PopoverContent
            {...contentHoverProps}
            ref={menu}
            aria-label="Reference details"
            mobileTitle="Reference details"
            data-omnyo-native-occlusion="passive"
            className="w-72 p-2.5 text-sm"
            side="top"
            align="start"
            hideWhenDetached
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            onEscapeKeyDown={(event) => {
              event.preventDefault();

              if (
                menu.current?.contains(
                  active.element.ownerDocument.activeElement,
                )
              )
                active.element.focus({ preventScroll: true });
              close();
            }}
          >
            <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <Icon
                name={referenceTypes[active.kind][1]}
                className="size-3.5"
                aria-hidden
              />
              {referenceTypes[active.kind][0]}
            </div>
            <div className="select-text font-mono text-xs [overflow-wrap:anywhere]">
              {active.value}
            </div>
            {active.detail && active.detail !== active.value ? (
              <div className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                {active.detail}
              </div>
            ) : null}
            <div className="mt-2 flex flex-wrap items-center gap-1">
              {active.href ? (
                <Button
                  size="sm"
                  variant="soft"
                  onClick={() => {
                    if (isCurrent(active)) active.element.click();
                    close();
                  }}
                >
                  Open
                </Button>
              ) : null}
              {active.beside ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    if (isCurrent(active)) active.beside?.();
                    close();
                  }}
                >
                  Open beside
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  void copyToClipboardWithToast(active.value, {
                    successMessage: "Copied",
                    errorMessage: "Couldn’t copy reference",
                  });
                  close();
                }}
              >
                Copy
              </Button>
            </div>
          </PopoverContent>
        </Popover>
      ) : null}
    </ReferenceContext.Provider>
  );
}
