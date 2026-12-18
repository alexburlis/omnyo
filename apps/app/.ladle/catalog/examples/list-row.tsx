import { useState } from "react";
import { ListRow } from "@omnyo/shared-ui/list-row";
import { StatusDot } from "@omnyo/shared-ui/status-row";

export function ListRowExample({
  chats,
}: {
  chats: readonly { id: string; title: string; running: boolean }[];
}) {
  const [openId, setOpenId] = useState(chats[0]?.id);

  return (
    <div className="w-full max-w-72">
      {chats.map((chat) => (
        <ListRow
          key={chat.id}
          selected={chat.id === openId}
          onClick={() => setOpenId(chat.id)}
        >
          <StatusDot
            tone={chat.running ? "active" : "neutral"}
            label={chat.running ? "Running" : "Idle"}
          />
          <span className="min-w-0 flex-1 truncate">{chat.title}</span>
        </ListRow>
      ))}
    </div>
  );
}
