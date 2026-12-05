import { useState } from "react";
import type { TaskStatus } from "../../shared/contract";
import type { WorkItem, WorkStage } from "../../shared/work-contract";
import { Button } from "@/components/ui/button";
import { WORK_DRAG_TYPE, WorkCard } from "./card";
import {
  WORK_COPY,
  WORK_STAGE_LABELS,
  deploySourcesLabel,
  noDeploySourceNote,
} from "./copy";
import { WorkGlyph, type WorkGlyphName } from "./icons";

export interface WorkColumn {
  stage: WorkStage;
  items: WorkItem[];
}

export const WORK_STAGE_GLYPHS: Record<WorkStage, WorkGlyphName> = {
  backlog: "backlog",
  todo: "kanban",
  in_progress: "progress",
  in_review: "pr",
  merged: "merge",
  live: "live",
};

const dropStatus: Partial<Record<WorkStage, TaskStatus>> = {
  backlog: "backlog",
  todo: "todo",
  in_progress: "in_progress",
  in_review: "in_review",
  merged: "done",
};

export interface WorkBoardProps {
  columns: WorkColumn[];
  now: number;
  selectedKey: string | null;
  onSelect: (key: string) => void;
  onMove: (item: WorkItem, status: TaskStatus) => void;
  canConnectDeploySource: boolean;
  onConnectDeploySource: () => void;
  deploySourceCount?: number;
  projectsWithoutDeploySource?: Array<{ projectId: string; name: string }>;
  projectWithoutDeploySource?: boolean;
}

export function WorkBoard({
  columns,
  now,
  selectedKey,
  onSelect,
  onMove,
  canConnectDeploySource,
  onConnectDeploySource,
  deploySourceCount = 0,
  projectsWithoutDeploySource = [],
  projectWithoutDeploySource = false,
}: WorkBoardProps) {
  const [visible, setVisible] = useState<Partial<Record<WorkStage, number>>>(
    {},
  );

  const items = columns.flatMap((column) => column.items);

  return (
    <div className="flex min-h-full min-w-0 items-stretch gap-3 overflow-x-auto p-4">
      {columns.map((column) => {
        const shown = visible[column.stage] ?? 4;
        const remaining = column.items.length - shown;
        const status = dropStatus[column.stage];
        const ghost = column.stage === "live" && projectWithoutDeploySource;

        return (
          <section
            key={column.stage}
            aria-label={WORK_STAGE_LABELS[column.stage]}
            data-work-column={column.stage}
            className="flex min-h-96 w-72 min-w-64 flex-1 flex-col rounded-xl border border-border bg-surface-recessed p-2"
            onDragOver={
              status
                ? (event) => {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                  }
                : undefined
            }
            onDrop={
              status
                ? (event) => {
                    event.preventDefault();
                    const id = event.dataTransfer.getData(WORK_DRAG_TYPE);
                    const item = items.find((item) => item.id === id);

                    if (item) onMove(item, status);
                  }
                : undefined
            }
          >
            <header className="flex h-8 items-center gap-2 px-1.5 text-xs">
              <WorkGlyph
                name={WORK_STAGE_GLYPHS[column.stage]}
                className="size-3.5 text-muted-foreground"
              />
              <h2 className="font-semibold">
                {WORK_STAGE_LABELS[column.stage]}
              </h2>
              <span className="text-muted-foreground">
                {column.items.length}
              </span>
              {column.stage === "live" ? (
                <span className="ml-auto text-2xs text-muted-foreground">
                  {deploySourcesLabel(deploySourceCount)}
                </span>
              ) : null}
            </header>
            {ghost ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 py-8 text-center">
                <WorkGlyph
                  name="live"
                  className="size-6 text-muted-foreground"
                />
                <p className="text-sm text-muted-foreground">
                  {WORK_COPY.ghostLive}
                </p>
                {canConnectDeploySource ? (
                  <Button
                    size="xs"
                    variant="soft"
                    onClick={onConnectDeploySource}
                  >
                    {WORK_COPY.connect}
                  </Button>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {WORK_COPY.askOwnerDeploySource}
                  </p>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                {column.items.slice(0, shown).map((item) => (
                  <WorkCard
                    key={item.id}
                    item={item}
                    now={now}
                    selected={selectedKey === item.key}
                    onSelect={onSelect}
                  />
                ))}
                {remaining > 0 ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() =>
                      setVisible((current) => ({
                        ...current,
                        [column.stage]: shown + 4,
                      }))
                    }
                  >
                    {remaining} more
                  </Button>
                ) : null}
              </div>
            )}
            {column.stage === "merged" && projectsWithoutDeploySource.length ? (
              <footer className="mt-auto rounded-lg border border-dashed border-border p-2 text-xs text-muted-foreground">
                <p>
                  {noDeploySourceNote(
                    projectsWithoutDeploySource.map((project) => project.name),
                  )}
                </p>
                {canConnectDeploySource ? (
                  <Button
                    size="xs"
                    variant="soft"
                    className="mt-2"
                    onClick={onConnectDeploySource}
                  >
                    {WORK_COPY.connectDeploySource}
                  </Button>
                ) : (
                  <p className="mt-1">{WORK_COPY.askOwnerDeploySource}</p>
                )}
              </footer>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
