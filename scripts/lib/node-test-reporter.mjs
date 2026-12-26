import { tap } from "node:test/reporters";

/** TAP totals include synthetic passes for empty files. Keep each file's own summary. */
export default async function* report(source) {
  const summaries = [];

  async function* observe() {
    for await (const event of source) {
      if (event.type === "test:summary" && event.data.file)
        summaries.push(event.data);

      yield event;
    }
  }

  yield* tap(observe());
  yield JSON.stringify(summaries) + "\n";
}
