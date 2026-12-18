export function childrenSummary(count: number, earlier = 0): string {
  if (earlier <= 0) return `${count} ${count === 1 ? "subchat" : "subchats"}`;

  if (earlier >= count) return `${count} ${count === 1 ? "earlier chat" : "earlier chats"}`;

  const subchats = count - earlier;

  return `${subchats} ${subchats === 1 ? "subchat" : "subchats"} · ${earlier} earlier`;
}

export function subchatHint(count: number, expanded: boolean, earlier = 0): string {
  return `${expanded ? "Hide" : "Show"} ${childrenSummary(count, earlier)}`;
}

export function subchatAriaLabel(
  count: number,
  expanded: boolean,
  title: string,
  earlier = 0,
): string {
  return `${expanded ? "Hide" : "Show"} ${childrenSummary(count, earlier)} of ${title}`;
}
