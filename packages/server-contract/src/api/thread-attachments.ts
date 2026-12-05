import { z } from "zod";

export const threadAttachmentsResponseSchema = z.object({
  attachments: z.array(
    z.object({
      path: z.string(),
      projectId: z.string(),
      name: z.string(),
      mimeType: z.string().nullable(),
      sizeBytes: z.number().int().nonnegative(),
      url: z.string(),
    }),
  ),
});

export type ThreadAttachmentsResponse = z.infer<
  typeof threadAttachmentsResponseSchema
>;
