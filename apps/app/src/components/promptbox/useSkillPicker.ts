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

type Group = {
  key: string;
  name: string;
  items: ProviderCommandSuggestion[];
  message: string;
  pending: boolean;
};

export function useSkillPicker(
  trigger: ActiveTrigger | null,
  commands: readonly ProviderCommandSuggestion[],
  resolver: SkillResolver | undefined,
  editorRef: RefObject<Editor | null>,
  select: (key: string | null) => void,
) {
  const [group, setGroup] = useState<Group | null>(null);
  const sequence = useRef(0);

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
      if (!item.skillChoices?.length || item.skillSelection) {
        insert(item);

        return;
      }

      if (active?.pending || !resolver) return;
      const editor = editorRef.current;
      const state = editor?.state;
      const request = ++sequence.current;

      const valid = () =>
        request === sequence.current &&
        current.current === key &&
        !!editor &&
        editor === editorRef.current &&
        !editor.isDestroyed &&
        state?.doc === editor.state.doc &&
        state.selection.eq(editor.state.selection);

      const name = item.name;
      setGroup({
        key,
        name,
        items: [],
        pending: true,
        message: "Checking " + name + "…",
      });
      select(null);
      void resolver
        .verify(name)
        .then((rows) => {
          if (!valid()) {
            if (sequence.current === request) back();

            return;
          }

          const items = rows.filter((choice) => !choice.equivalent);

          const lost =
            rows.length !== item.skillChoices?.length ||
            rows.some(
              (row) =>
                !item.skillChoices?.some(
                  (choice) => choice.id === row.skillSelection?.id,
                ),
            );

          if (items.length === 1 && !lost) {
            back();
            insert(items[0]!);

            return;
          }

          setGroup({
            key,
            name,
            items,
            pending: false,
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
              pending: false,
              message: "Skill unavailable · Refresh and choose again",
            });
          else if (sequence.current === request) back();
        });
    },
    [active?.pending, back, editorRef, key, resolver, select],
  );

  return { active, apply, back };
}
