import { useMemo } from "react";
import {
  experimental_useAppNavigate,
  usePluginResource,
  useRealtime,
  useRpc,
  type ExperimentalNeedsYouItem,
} from "@omnyo/plugin-sdk/app";
import type { teamChatRpcContract } from "../contract";
import type { TeamAttentionItem } from "../contract-shared";
import { buildChannelSubPath } from "./types";
import { teamChatStartupRead, useTeamChatBootstrap } from "./state";

export function useTeamNeedsYouItems(): readonly ExperimentalNeedsYouItem[] {
  const rpc = useRpc<typeof teamChatRpcContract>();
  const navigate = experimental_useAppNavigate();
  const bootstrap = useTeamChatBootstrap();

  const resource = usePluginResource<{ items: TeamAttentionItem[] }>({
    key: ["team-chat", "attention"],
    load: () => rpc.call("attention.list", {}, teamChatStartupRead),
    staleTime: 60_000,
  });

  useRealtime("chat", () => resource.invalidate());

  const items = useMemo(
    () =>
      (resource.data?.items ?? []).map((item): ExperimentalNeedsYouItem => {
        const author =
          bootstrap.data?.profiles.find(
            (profile) => profile.userId === item.authorUserId,
          )?.displayName ?? item.authorUserId;

        const open = () =>
          navigate.toPluginPanel("chat", {
            subPath: buildChannelSubPath(
              item.channelId,
              item.parentMessageId ?? item.messageId,
            ),
          });

        return {
          id: item.messageId,
          space: "team",
          kind: "mention",
          title:
            item.channelKind === "dm"
              ? author
              : `#${item.channelName ?? item.channelId}`,
          description:
            item.channelKind === "dm" ? item.body : `${author}: ${item.body}`,
          projectId: item.channelKind === "dm" ? null : item.projectId,
          since: item.createdAt,
          open,
          actions: [{ label: "Reply", run: open }],
          dismiss: async () => {
            const { token } = await rpc.call("attention.dismiss", {
              messageId: item.messageId,
            });

            resource.invalidate();
            bootstrap.invalidate();

            return async () => {
              if (token === null) return;
              await rpc.call("attention.restore", {
                messageId: item.messageId,
                token,
              });
              resource.invalidate();
              bootstrap.invalidate();
            };
          },
        };
      }),
    [bootstrap, navigate, resource, rpc],
  );

  if (resource.error) throw resource.error;

  return items;
}
