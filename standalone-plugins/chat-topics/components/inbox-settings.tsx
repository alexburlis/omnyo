import { experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";
import { INBOX_GROUP_LABEL, inboxGroups } from "../lib/inbox-groups.ts";
import {
  ALWAYS_SHOWN_SECTION,
  INBOX_SECTION_LABEL,
  isDefaultSections,
  resetInboxSections,
  setInboxSectionShown,
  setInboxShowEmpty,
  stepInboxGroup,
  stepInboxSection,
  useInboxSections,
} from "../lib/inbox-order.ts";
import { useInboxPreferencesSync } from "../lib/use-inbox-sync.ts";

interface MoveButtonsProps {
  label: string;
  first: boolean;
  last: boolean;
  onMove: (step: -1 | 1) => void;
}

function MoveButtons({ label, first, last, onMove }: MoveButtonsProps) {
  return (
    <span className="inline-flex gap-0.5">
      <button
        type="button"
        className="ct-tags-button"
        aria-label={`Move ${label} up`}
        disabled={first}
        onClick={() => onMove(-1)}
      >
        <Icon name="ArrowUp" aria-hidden className="size-3.5" />
      </button>
      <button
        type="button"
        className="ct-tags-button"
        aria-label={`Move ${label} down`}
        disabled={last}
        onClick={() => onMove(1)}
      >
        <Icon name="ArrowDown" aria-hidden className="size-3.5" />
      </button>
    </span>
  );
}

export function InboxSectionSettings() {
  useInboxPreferencesSync();
  const sections = useInboxSections();
  const groups = inboxGroups(sections.order);

  return (
    <div className="ct-tags">
      <p className="ct-tags-hint">
        Choose which chats the Inbox shows and in what order. Needs you can’t be hidden, and groups
        with no chats stay out unless you show empty groups. You can also drag a heading or
        right-click the Inbox. Your choice syncs across your devices.
      </p>
      <ol className="grid gap-3 m-0 p-0 list-none max-w-[320px]" aria-label="Inbox groups">
        {groups.map((group, groupIndex) => {
          const groupLabel = INBOX_GROUP_LABEL[group.key];

          return (
            <li key={group.key} className="grid gap-1.5" data-inbox-group={group.key}>
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-sm font-semibold">{groupLabel}</span>
                <MoveButtons
                  label={groupLabel}
                  first={groupIndex === 0}
                  last={groupIndex === groups.length - 1}
                  onMove={(step) => stepInboxGroup(group.key, step)}
                />
              </div>
              <ol className="grid gap-1.5 m-0 ps-3 list-none" aria-label={`Chats in ${groupLabel}`}>
                {group.members.map((key, index) => {
                  const label = INBOX_SECTION_LABEL[key];
                  const locked = key === ALWAYS_SHOWN_SECTION;

                  return (
                    <li
                      key={key}
                      className="flex items-center justify-between gap-1.5"
                      data-inbox-section={key}
                    >
                      <label className="ct-inbox-toggle">
                        <input
                          type="checkbox"
                          checked={!sections.hidden.has(key)}
                          disabled={locked}
                          title={locked ? "Needs you can’t be hidden" : undefined}
                          onChange={(event) =>
                            setInboxSectionShown(key, event.currentTarget.checked)
                          }
                        />
                        <span>{label}</span>
                      </label>
                      {group.members.length === 1 ? null : (
                        <MoveButtons
                          label={`${label} in ${groupLabel}`}
                          first={index === 0}
                          last={index === group.members.length - 1}
                          onMove={(step) => stepInboxSection(key, step)}
                        />
                      )}
                    </li>
                  );
                })}
              </ol>
            </li>
          );
        })}
      </ol>
      <label className="ct-inbox-toggle">
        <input
          type="checkbox"
          checked={sections.showEmpty}
          onChange={(event) => setInboxShowEmpty(event.currentTarget.checked)}
        />
        <span>Show empty groups</span>
      </label>
      <div>
        <button
          type="button"
          className="ct-tags-add"
          disabled={isDefaultSections(sections)}
          onClick={resetInboxSections}
        >
          Reset to default
        </button>
      </div>
    </div>
  );
}
