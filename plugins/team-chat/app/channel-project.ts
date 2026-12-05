import type { ChannelSummary } from "../contract-shared";

export function channelsForProject<T extends Pick<ChannelSummary, "projectId">>(
  channels: readonly T[],
  projectId: string | null,
) {
  return {
    matching: channels.filter(
      (channel) => projectId === null || channel.projectId === projectId,
    ),
    other:
      projectId === null
        ? []
        : channels.filter((channel) => channel.projectId !== projectId),
  };
}
