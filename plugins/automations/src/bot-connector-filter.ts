export function matchesConnectorFilter(
  actors: readonly string[],
  kinds: readonly string[],
  actor: string,
  kind: string,
) {
  return (
    actor.length > 0 &&
    kind.length > 0 &&
    actors.includes(actor) &&
    kinds.includes(kind)
  );
}
