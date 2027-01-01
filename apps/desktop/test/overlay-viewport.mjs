export async function* rendererRunsByViewport(
  runs,
  setViewport,
  matchesViewport,
) {
  const groups = Map.groupBy(runs, ({ viewport }) => viewport.join(","));

  for (const group of groups.values()) {
    for (const [index, run] of group.entries()) {
      if (index === 0 || !(await matchesViewport(run.viewport)))
        await setViewport(run.viewport);
      yield run;
    }
  }
}
