export interface FetchProjectAttachmentArgs {
  expectedSizeBytes?: number;
  maxBytes: number;
  path: string;
  projectId: string;
  threadId: string;
}

export interface FetchedProjectAttachment {
  bytes: Uint8Array;
  imageTicket?: string;
}

export type FetchProjectAttachment = (
  args: FetchProjectAttachmentArgs,
) => Promise<FetchedProjectAttachment>;
