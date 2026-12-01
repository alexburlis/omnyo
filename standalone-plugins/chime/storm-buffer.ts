function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

type BufferState<T> =
  | { kind: "idle" }
  | { kind: "buffering"; items: T[]; timer: ReturnType<typeof setTimeout> }
  | { kind: "disposed" };

type BufferEvent<T> = { kind: "push"; item: T } | { kind: "flush" } | { kind: "dispose" };

export class StormBuffer<T> {
  private state: BufferState<T> = { kind: "idle" };

  constructor(
    private readonly windowMs: number,
    private readonly choose: (items: T[]) => T | null,
    private readonly flushItem: (item: T) => void,
  ) {}

  push(item: T): void {
    this.dispatch({ kind: "push", item });
  }

  dispose(): void {
    this.dispatch({ kind: "dispose" });
  }

  private dispatch(event: BufferEvent<T>): void {
    const state = this.state;

    switch (state.kind) {
      case "idle":
        switch (event.kind) {
          case "push": {
            const timer = setTimeout(() => this.dispatch({ kind: "flush" }), this.windowMs);
            this.state = { kind: "buffering", items: [event.item], timer };

            return;
          }
          case "flush":
            return;
          case "dispose":
            this.state = { kind: "disposed" };

            return;
          default:
            return assertNever(event);
        }
      case "buffering":
        switch (event.kind) {
          case "push":
            state.items.push(event.item);

            return;
          case "flush": {
            const items = state.items;
            this.state = { kind: "idle" };
            const chosen = this.choose(items);

            if (chosen !== null) this.flushItem(chosen);

            return;
          }
          case "dispose":
            clearTimeout(state.timer);
            this.state = { kind: "disposed" };

            return;
          default:
            return assertNever(event);
        }
      case "disposed":
        switch (event.kind) {
          case "push":
          case "flush":
          case "dispose":
            return;
          default:
            return assertNever(event);
        }
      default:
        return assertNever(state);
    }
  }
}
