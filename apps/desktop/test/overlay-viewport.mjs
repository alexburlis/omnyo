export async function* rendererRunsByViewport(runs, setViewport) {
  for (const run of runs) {
    await setViewport(run.viewport);
    yield run;
  }
}
