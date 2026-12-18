import { useEffect, useRef, useState, type ReactNode } from "react";
import { experimental_Icon as Icon, useSdk } from "@omnyo/plugin-sdk/app";
import type { PluginSidebarThread } from "@omnyo/plugin-sdk/app";
import {
  transitionInlineEdit,
  type InlineEditEvent,
  type InlineEditState,
} from "../lib/ui-machines.ts";

export interface InlineTitleEdit {
  isEditing: boolean;
  pendingValue: string | null;
  error: string | null;
  start: () => void;
  editor: ReactNode;
}

interface InlineTextEditOptions {
  read: () => string | null;
  commit: (value: string) => Promise<void>;
  label: string;
  emptyError: string;
  failure: string | null;
  className: string;
}

export function useInlineTextEdit({
  read,
  commit,
  label,
  emptyError,
  failure: failureText,
  className,
}: InlineTextEditOptions): InlineTitleEdit {
  const [state, setState] = useState<InlineEditState>({ kind: "idle", attempt: 0 });
  const stateRef = useRef<InlineEditState>(state);
  const mountedRef = useRef(true);
  const inputRef = useRef<HTMLInputElement>(null);
  const isEditing = state.kind === "editing";

  const dispatch = (event: InlineEditEvent) => {
    const next = transitionInlineEdit(stateRef.current, event);
    stateRef.current = next;
    setState(next);

    return next;
  };

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (isEditing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [isEditing]);

  const start = () => {
    const value = stateRef.current.kind === "saving" ? stateRef.current.value : read();

    if (value === null || stateRef.current.kind === "editing") return;
    dispatch({ type: "START", original: value });
  };

  const save = () => {
    const current = stateRef.current;

    if (current.kind !== "editing") return;
    const next = dispatch({ type: "SUBMIT", emptyError });

    if (next.kind !== "saving") return;
    const sent = next.attempt;

    commit(next.value).then(
      () => {
        if (mountedRef.current) dispatch({ type: "COMMIT_OK", attempt: sent });
      },
      () => {
        if (mountedRef.current) dispatch({ type: "COMMIT_ERR", attempt: sent, error: failureText });
      },
    );
  };

  const editor =
    state.kind !== "editing" ? null : (
      <input
        ref={inputRef}
        className={className}
        data-sidebar-rename-editor=""
        aria-label={label}
        aria-invalid={state.error !== null}
        value={state.value}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        onChange={(event) => dispatch({ type: "CHANGE", value: event.currentTarget.value })}
        onBlur={save}
        onKeyDown={(event) => {
          event.stopPropagation();

          if (event.key === "Escape") {
            event.preventDefault();
            dispatch({ type: "CANCEL" });
          } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            save();
          }
        }}
      />
    );

  const error = state.kind === "editing" || state.kind === "failed" ? state.error : null;

  return {
    isEditing,
    pendingValue: state.kind === "saving" ? state.value : null,
    error,
    start,
    editor,
  };
}

export function useInlineTitleEdit(
  thread: PluginSidebarThread | undefined,
  className = "ct-row-title-input",
): InlineTitleEdit {
  const sdk = useSdk();

  return useInlineTextEdit({
    read: () => (thread === undefined ? null : (thread.title ?? thread.displayTitle)),
    commit: async (title) => {
      if (thread !== undefined) await sdk.threads.update({ threadId: thread.id, title });
    },
    label: "Chat title",
    emptyError: "Enter a chat title.",
    failure: "Could not rename the chat.",
    className,
  });
}

export function RenameAlert({ edit }: { edit: InlineTitleEdit }) {
  if (edit.isEditing || edit.error === null) return null;

  return (
    <span
      role="alert"
      className="inline-flex shrink-0 text-destructive-text"
      title={edit.error}
      aria-label={edit.error}
    >
      <Icon name="AlertCircle" className="size-3.5" />
    </span>
  );
}
