import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";

export const MAX_STORED_SNAPSHOTS = 50;

export const configSchema = z.object({
  environmentId: z.string().min(1),
  providerId: z.string().min(1),
  model: z.string().min(1),
  serviceTier: z.string().min(1).optional(),
  reasoningLevel: z.string().min(1),
});

export type Config = z.infer<typeof configSchema>;

export const targetSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  path: z.string(),
  name: z.string(),
  projectName: z.string().optional(),
  hostId: z.string().optional(),
  hostName: z.string().optional(),
  isWorktree: z.boolean().optional(),
  branchName: z.string().nullable().optional(),
  environmentProviderId: z.string().optional(),
});

export type Target = z.infer<typeof targetSchema>;

export const snapshotSectionNames = [
  "meta",
  "selection",
  "element",
  "ancestors",
  "subtree",
  "react",
  "diagnostics",
] as const;

export const snapshotSectionSchema = z.enum(snapshotSectionNames);

export type SnapshotSection = z.infer<typeof snapshotSectionSchema>;

export const rectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});

export const selectionSchema = z.object({
  tag: z.string(),
  role: z.string(),
  name: z.string(),
  context: z.array(z.string()),
  hooks: z.array(z.string()),
  selector: z.string(),
  label: z.string(),
  text: z.string(),
  rect: rectSchema,
  pathname: z.string(),
  threadId: z.string().nullable(),
});

export const scrollMetricsSchema = z.object({
  clientWidth: z.number(),
  clientHeight: z.number(),
  scrollWidth: z.number(),
  scrollHeight: z.number(),
  scrollTop: z.number(),
  scrollLeft: z.number(),
});

export const boxMetricsSchema = scrollMetricsSchema.extend({
  rect: rectSchema.extend({
    top: z.number(),
    right: z.number(),
    bottom: z.number(),
    left: z.number(),
  }),
  offsetWidth: z.number(),
  offsetHeight: z.number(),
  isScrollableX: z.boolean(),
  isScrollableY: z.boolean(),
});

export const ancestorNodeSchema = z.object({
  depth: z.number().int().min(1),
  tag: z.string(),
  id: z.string(),
  className: z.string(),
  role: z.string(),
  attributes: z.record(z.string(), z.string()),
  rect: rectSchema,
  scroll: scrollMetricsSchema,
  layout: z.record(z.string(), z.string()),
});

export const siblingNodeSchema = z.object({
  index: z.number().int().min(0),
  isSelected: z.boolean(),
  tag: z.string(),
  id: z.string(),
  role: z.string(),
  attributes: z.record(z.string(), z.string()),
  rect: rectSchema,
  display: z.string(),
});

export interface DomTreeNode {
  tag: string;
  id: string;
  className: string;
  role: string;
  attributes: Record<string, string>;
  rect: { x: number; y: number; width: number; height: number };
  scroll: {
    clientWidth: number;
    clientHeight: number;
    scrollWidth: number;
    scrollHeight: number;
    scrollTop: number;
    scrollLeft: number;
  };
  text: string;
  childCount: number;
  truncated?: boolean;
  children: DomTreeNode[];
}

export const domTreeNodeSchema: z.ZodType<DomTreeNode> = z.lazy(() =>
  z.object({
    tag: z.string(),
    id: z.string(),
    className: z.string(),
    role: z.string(),
    attributes: z.record(z.string(), z.string()),
    rect: rectSchema,
    scroll: scrollMetricsSchema,
    text: z.string(),
    childCount: z.number().int().min(0),
    truncated: z.boolean().optional(),
    children: z.array(domTreeNodeSchema),
  }),
);

export const reactFrameSchema = z.object({
  name: z.string(),
  source: z.string().optional(),
});

export const diagnosticErrorSchema = z.object({
  kind: z.enum(["error", "unhandledrejection"]),
  message: z.string(),
  source: z.string().optional(),
  at: z.string(),
});

export const diagnosticLongTaskSchema = z.object({
  startTimeMs: z.number(),
  durationMs: z.number(),
  name: z.string(),
});

export const scrollContainerDiagnosticSchema = z.object({
  depth: z.number().int().min(0),
  tag: z.string(),
  id: z.string(),
  role: z.string(),
  testId: z.string().optional(),
  display: z.string(),
  flexDirection: z.string(),
  overflow: z.string(),
  overflowX: z.string(),
  overflowY: z.string(),
  clientHeight: z.number(),
  scrollHeight: z.number(),
  scrollTop: z.number(),
  clientWidth: z.number(),
  scrollWidth: z.number(),
  isClippingWithoutScroll: z.boolean(),
});

export const snapshotPayloadSchema = z.object({
  version: z.literal(1),
  capturedAt: z.string(),
  capturedAtMs: z.number(),
  truncated: z.boolean(),
  selection: selectionSchema,
  meta: z.object({
    url: z.object({
      origin: z.string(),
      pathname: z.string(),
      search: z.string(),
      hash: z.string(),
    }),
    threadId: z.string().nullable(),
    viewport: z.object({
      width: z.number(),
      height: z.number(),
      devicePixelRatio: z.number(),
      scrollX: z.number(),
      scrollY: z.number(),
    }),
    document: z.object({
      title: z.string(),
      visibilityState: z.string(),
      htmlClasses: z.string(),
      htmlDataAttributes: z.record(z.string(), z.string()),
      bodyClasses: z.string(),
      activeElement: z
        .object({
          tag: z.string(),
          id: z.string(),
          role: z.string(),
        })
        .nullable(),
    }),
    performance: z.object({
      nowMs: z.number(),
      domNodeCount: z.number().int().min(0),
      jsHeapUsedBytes: z.number().optional(),
      jsHeapTotalBytes: z.number().optional(),
      jsHeapLimitBytes: z.number().optional(),
    }),
  }),
  element: z.object({
    tag: z.string(),
    id: z.string(),
    className: z.string(),
    role: z.string(),
    accessibleName: z.string(),
    attributes: z.record(z.string(), z.string()),
    inlineStyle: z.string(),
    box: boxMetricsSchema,
    computedStyle: z.record(z.string(), z.string()),
    text: z.string(),
  }),
  ancestors: z.array(ancestorNodeSchema),
  subtree: z.object({
    siblings: z.array(siblingNodeSchema),
    children: z.array(domTreeNodeSchema),
    totalDescendants: z.number().int().min(0),
    truncated: z.boolean(),
  }),
  react: z.object({
    components: z.array(reactFrameSchema),
  }),
  diagnostics: z.object({
    scrollContainers: z.array(scrollContainerDiagnosticSchema),
    recentErrors: z.array(diagnosticErrorSchema),
    longTasks: z.array(diagnosticLongTaskSchema),
  }),
});

export type SnapshotPayload = z.infer<typeof snapshotPayloadSchema>;

export const savedSnapshotRefSchema = z.object({
  id: z.string(),
  capturedAt: z.string(),
});

export type SavedSnapshotRef = z.infer<typeof savedSnapshotRefSchema>;

export const storedSnapshotSchema = snapshotPayloadSchema.extend({
  id: z.string(),
});

export type StoredSnapshot = z.infer<typeof storedSnapshotSchema>;

export const snapshotSummarySchema = z.object({
  id: z.string(),
  capturedAt: z.string(),
  pathname: z.string(),
  threadId: z.string().nullable(),
  elementSummary: z.string(),
  tag: z.string(),
  role: z.string(),
});

export type SnapshotSummary = z.infer<typeof snapshotSummarySchema>;

export const rpcContract = defineRpcContract({
  config: { input: z.null(), output: configSchema.nullable() },
  save: { input: configSchema, output: configSchema },
  targets: { input: z.null(), output: z.array(targetSchema) },
  saveSnapshot: { input: snapshotPayloadSchema, output: savedSnapshotRefSchema },
  snapshot: {
    input: z.object({ id: z.string().min(1) }),
    output: storedSnapshotSchema.nullable(),
  },
  snapshots: {
    input: z.object({ limit: z.number().int().min(1).max(100).optional() }).nullable(),
    output: z.array(snapshotSummarySchema),
  },
});
