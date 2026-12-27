export function deferred() {
  let resolve = () => {};

  const done = new Promise<void>((complete) => {
    resolve = complete;
  });

  return { done, resolve };
}
