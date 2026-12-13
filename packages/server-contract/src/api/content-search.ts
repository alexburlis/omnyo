import { z } from "zod";
import {
  contentSearchOperationSchema,
  type ContentSearchResult,
} from "@omnyo/host-daemon-contract";

export const contentSearchRequestSchema = z.strictObject({
  searchId: z.uuid(),
  operation: contentSearchOperationSchema,
});

export const projectContentSearchRequestSchema =
  contentSearchRequestSchema.extend({ hostId: z.string().min(1).optional() });

export type ContentSearchRequest = z.infer<typeof contentSearchRequestSchema>;

export type ProjectContentSearchRequest = z.infer<
  typeof projectContentSearchRequestSchema
>;

export interface ContentSearchResponse {
  root: string;
  hostId: string;
  result: ContentSearchResult;
}
