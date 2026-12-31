import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { Editor } from "@tiptap/react";
import type {
  ActiveTrigger,
  ProviderCommandSuggestion,
} from "@omnyo/client-core";
import type { SkillResolver } from "@/hooks/useCommandSuggestions";
import { appToast } from "@/components/ui/app-toast";
import { useLatestRef } from "@/hooks/useLatestRef";
import { parsePromptEditorMentionAttrs } from "./editor/prompt-editor-serialization";
import { typeaheadSuggestionKey } from "./mentions/MentionMenu";
import { PENDING_SKILL_REVISION } from "./mentions/prompt-mention-display";

type SkillSelection = ProviderCommandSuggestion["skillSelection"];

function bindSkill(
  editor: Editor,
  name: string,
  id: string,
  verified: SkillSelection,
): SkillSelection {
  const tr = editor.state.tr;
  let found = false;
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name !== "mention") return;

    const resource = parsePromptEditorMentionAttrs(node.attrs)?.resource;

    if (
      resource?.kind !== "command" ||
      resource.name !== name ||
      resource.skillSelection?.id !== id ||
      resource.skillSelection.revision !== PENDING_SKILL_REVISION
    )
      return;
    found = true;

    if (verified)
      tr.setNodeAttribute(pos, "resource", {
        ...resource,
        skillSelection: verified,
      });
  });

  if (!found) return undefined;

  if (tr.docChanged) editor.view.dispatch(tr.setMeta("addToHistory", false));
  else
    appToast.error(
      "Skill unavailable or changed. Reconnect its source or choose it again.",
    );

  return verified;
}

type Group = {
  key: string;
  name: string;
  items: ProviderCommandSuggestion[];
  message: string;
  pending?: ReturnType<SkillResolver["verify"]>;
};

export function useSkillPicker(
  trigger: ActiveTrigger | null,
  commands: readonly ProviderCommandSuggestion[],
  resolver: SkillResolver | undefined,
  editorRef: RefObject<Editor | null>,
  selectedKey: string | null,
  select: (key: string | null) => void,
) {
  const [group, setGroup] = useState<Group | null>(null);
  const sequence = useRef(0);
  const route = useLatestRef(resolver?.key);
  const navigating = useLatestRef(selectedKey);
  const pendingSkills = useRef(new Map<string, Promise<SkillSelection>>());

  const key = JSON.stringify([
    resolver?.key,
    trigger,
    commands
      .filter((c) => c.skillChoices)
      .map((c) => [c.name, c.skillChoices?.map((s) => s.id)]),
  ]);

  const current = useRef(key);
  current.current = key;
  const active = group?.key === key ? group : null;

  useEffect(() => {
    setGroup((old) => (old?.key === key ? old : null));

    const invalidate = () => {
      sequence.current++;
    };

    return invalidate;
  }, [key]);

  const back = useCallback(() => {
    sequence.current++;
    setGroup(null);
    select(null);
  }, [select]);

  const apply = useCallback(
    (
      item: ProviderCommandSuggestion,
      insert: (choice: ProviderCommandSuggestion) => void,
    ) => {
      if (
        !item.skillChoices?.length ||
        (item.skillSelection &&
          item.skillSelection.revision !== PENDING_SKILL_REVISION)
      ) {
        insert(item);

        return;
      }

      const editor = editorRef.current;

      if (!resolver || !editor || editor.isDestroyed) return;

      const name = item.name;

      const items = item.skillSelection
        ? [item]
        : item.skillChoices.map((choice): ProviderCommandSuggestion => ({
            ...item,
            description: choice.description,
            skillSelection: {
              version: 1,
              id: choice.id,
              label: choice.label,
              revision: PENDING_SKILL_REVISION,
            },
          }));

      if (items.length === 1) {
        const selected = items[0]!;
        const choice = selected.skillSelection!;
        back();
        insert(selected);

        const checks = pendingSkills.current;

        if (checks.has(choice.id)) return;

        const check = active?.pending ?? resolver.verify(name, choice.id);

        const binding = check
          .catch(() => [])
          .then((rows) => {
            checks.delete(choice.id);

            if (
              editor !== editorRef.current ||
              editor.isDestroyed ||
              route.current !== resolver.key
            )
              return undefined;

            const verified = rows.find(
              (row) =>
                row.name === name &&
                row.skillSelection?.id === choice.id &&
                row.skillSelection.revision !== PENDING_SKILL_REVISION,
            )?.skillSelection;

            return bindSkill(editor, name, choice.id, verified);
          });

        checks.set(choice.id, binding);

        return;
      }

      const state = editor.state;
      const request = ++sequence.current;

      const valid = () =>
        request === sequence.current &&
        current.current === key &&
        editor === editorRef.current &&
        !editor.isDestroyed &&
        state.doc === editor.state.doc &&
        state.selection.eq(editor.state.selection);

      const pending = resolver.verify(name);
      setGroup({
        key,
        name,
        items,
        pending,
        message: name + " · " + items.length + " sources",
      });
      select(null);
      void pending
        .then((rows) => {
          if (!valid()) {
            if (sequence.current === request) back();

            return;
          }

          // INVARIANT: Once the user highlights a source, collapsing equivalent copies would change the target of Enter.
          const items = navigating.current
            ? rows
            : rows.filter((choice) => !choice.equivalent);

          const lost =
            rows.length !== item.skillChoices?.length ||
            rows.some(
              (row) =>
                !item.skillChoices?.some(
                  (choice) => choice.id === row.skillSelection?.id,
                ),
            );

          const selected = navigating.current;

          if (
            selected &&
            !items.some((row) => typeaheadSuggestionKey(row) === selected)
          ) {
            setGroup({
              key,
              name,
              items: [],
              message: "Selected source unavailable · Go back and choose again",
            });

            return;
          }

          if (items.length === 1 && !lost) {
            back();
            insert(items[0]!);

            return;
          }

          setGroup({
            key,
            name,
            items,
            message: !items.length
              ? "Skill unavailable · Refresh and choose again"
              : lost
                ? "Sources changed · Choose an available copy"
                : name + " · " + items.length + " versions",
          });
        })
        .catch(() => {
          if (valid())
            setGroup({
              key,
              name,
              items: [],
              message: "Skill unavailable · Refresh and choose again",
            });
          else if (sequence.current === request) back();
        });
    },
    [
      active?.pending,
      back,
      editorRef,
      key,
      navigating,
      resolver,
      route,
      select,
    ],
  );

  return { active, apply, back, pendingSkills };
}
