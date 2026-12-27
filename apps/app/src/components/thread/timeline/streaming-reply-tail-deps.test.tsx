// @vitest-environment jsdom
import { useRef } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useStreamingReplyTail } from "./streaming-reply-tail";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function TailHarness({
  enabled,
  tailKey,
  contentKey,
  tick,
}: {
  enabled: boolean;
  tailKey: string;
  contentKey: string;
  tick: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useStreamingReplyTail(ref, enabled, tailKey, contentKey);

  return (
    <div ref={ref} data-tick={tick}>
      <span data-streaming-word="0">Hello</span>{" "}
      <span data-streaming-word="1">world</span>
    </div>
  );
}

describe("useStreamingReplyTail dependency and hidden-tab guards", () => {
  it("skips rescanning DOM when parent re-renders with identical contentKey", () => {
    const querySpy = vi.spyOn(HTMLElement.prototype, "querySelectorAll");

    const view = render(
      <TailHarness enabled tailKey="0" contentKey="Hello world" tick={0} />,
    );

    expect(querySpy).toHaveBeenCalledTimes(1);
    view.rerender(
      <TailHarness enabled tailKey="0" contentKey="Hello world" tick={1} />,
    );
    expect(querySpy).toHaveBeenCalledTimes(1);

    view.rerender(
      <TailHarness enabled tailKey="0" contentKey="Hello world!" tick={2} />,
    );
    expect(querySpy).toHaveBeenCalledTimes(2);
  });

  it("does not schedule requestAnimationFrame while document is hidden", () => {
    const hiddenGetter = vi
      .spyOn(document, "hidden", "get")
      .mockReturnValue(true);

    const rafSpy = vi.spyOn(window, "requestAnimationFrame");

    const view = render(
      <TailHarness enabled tailKey="0" contentKey="Hello" tick={0} />,
    );

    view.rerender(
      <TailHarness enabled tailKey="0" contentKey="Hello world" tick={1} />,
    );

    expect(rafSpy).not.toHaveBeenCalled();
    hiddenGetter.mockRestore();
  });
});
