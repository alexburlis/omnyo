import { z } from "zod";
import type { PluginMessageDirectiveProps } from "@omnyo/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";

const title = z.string().trim().min(1).max(200);

const browserComplete = z.object({ title });

const line = z
  .string()
  .regex(/^[1-9]\d*$/u)
  .transform(Number)
  .pipe(z.int());

const codeComment = z
  .object({
    title,
    body: z.string().trim().min(1).max(8000),
    file: z.string().trim().min(1).max(4096),
    start: line.optional(),
    end: line.optional(),
    priority: z.enum(["0", "1", "2", "3"]).optional(),
    confidence: z
      .string()
      .regex(/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/u)
      .transform(Number)
      .optional(),
  })
  .refine(
    ({ start, end }) =>
      end === undefined || (start !== undefined && start <= end),
  );

const artifactTemplate = z.object({
  display_name: title,
  skill_name: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*$/u)
    .max(128),
  artifact_kind: z
    .string()
    .regex(/^[a-z][a-z0-9_-]*$/u)
    .max(64),
});

export function BrowserCompleteDirective({
  attributes,
  source,
}: PluginMessageDirectiveProps) {
  const result = browserComplete.safeParse(attributes);

  if (!result.success) return <>{source}</>;

  return (
    <div className="flex min-w-0 items-start gap-2 text-muted-foreground">
      <Icon name="Globe" aria-hidden className="mt-1 size-3.5 shrink-0" />
      <span className="min-w-0 break-words">{result.data.title}</span>
    </div>
  );
}

export function CodeCommentDirective({
  attributes,
  source,
}: PluginMessageDirectiveProps) {
  const result = codeComment.safeParse(attributes);

  if (!result.success) return <>{source}</>;

  const { title, body, file, start, end, priority, confidence } = result.data;
  const location = start === undefined ? file : `${file}:${start}`;

  const range =
    end !== undefined && end !== start ? `${location}–${end}` : location;

  const priorityLabel = priority === undefined ? null : `[P${priority}]`;

  return (
    <div className="min-w-0 space-y-1 rounded-md border border-border bg-surface-raised px-3 py-2">
      <div className="break-words font-medium text-foreground">
        {priorityLabel !== null && !title.startsWith(priorityLabel)
          ? `${priorityLabel} `
          : null}
        {title}
      </div>
      <div className="break-all font-mono text-xs text-muted-foreground">
        {range}
      </div>
      <div className="whitespace-pre-wrap break-words text-foreground">
        {body}
      </div>
      {confidence === undefined ? null : (
        <div className="text-xs text-muted-foreground">
          {Math.round(confidence * 100)}% confidence
        </div>
      )}
    </div>
  );
}

export function ArtifactTemplateDirective({
  attributes,
  source,
}: PluginMessageDirectiveProps) {
  const result = artifactTemplate.safeParse(attributes);

  if (!result.success) return <>{source}</>;

  const { display_name, skill_name, artifact_kind } = result.data;

  return (
    <div className="flex min-w-0 items-start gap-2 rounded-md border border-border bg-surface-raised px-3 py-2">
      <Icon
        name="FileText"
        aria-hidden
        className="mt-1 size-3.5 shrink-0 text-muted-foreground"
      />
      <div className="min-w-0">
        <div className="break-words font-medium text-foreground">
          {display_name}
        </div>
        <div className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
          <span className="first-letter:uppercase">
            {artifact_kind.replace(/[-_]/gu, " ")} template
          </span>
          <span className="break-all font-mono">${skill_name}</span>
        </div>
      </div>
    </div>
  );
}
