export function childrenSummary(count: number, earlier = 0): string {
  if (earlier <= 0) return `${count} ${count === 1 ? "subchat" : "subchats"}`;

  if (earlier >= count) return `${count} ${count === 1 ? "earlier chat" : "earlier chats"}`;

  const subchats = count - earlier;

  return `${subchats} ${subchats === 1 ? "subchat" : "subchats"} · ${earlier} earlier`;
}

export function subchatHint(count: number, fresh: number, expanded: boolean, earlier = 0): string {
  const summary = childrenSummary(count, earlier);
  const news = fresh === 0 ? "" : ` · ${fresh} with new replies`;

  return `${expanded ? "Hide" : "Show"} ${summary}${news}`;
}

export function subchatAriaLabel(
  count: number,
  fresh: number,
  expanded: boolean,
  title: string,
  earlier = 0,
): string {
  const summary = childrenSummary(count, earlier);
  const news = fresh === 0 ? "" : `, ${fresh} with new replies`;

  return `${expanded ? "Hide" : "Show"} ${summary} of ${title}${news}`;
}
