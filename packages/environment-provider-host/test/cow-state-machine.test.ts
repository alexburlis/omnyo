import { describe, expect, it } from "vitest";
import {
  transitionBaseImageState,
  transitionCowWorkspaceState,
} from "../src/cow-workspace/state-machine.js";

describe("CoW workspace state machines", () => {
  it("walks base image lifecycle through preparing -> sealing -> sealed -> retiring -> retired", () => {
    let phase = transitionBaseImageState("preparing", {
      type: "begin-sealing",
    });

    expect(phase).toBe("sealing");
    phase = transitionBaseImageState(phase, { type: "seal-complete" });
    expect(phase).toBe("sealed");
    phase = transitionBaseImageState(phase, { type: "begin-retire" });
    expect(phase).toBe("retiring");
    phase = transitionBaseImageState(phase, { type: "retire-complete" });
    expect(phase).toBe("retired");
  });

  it("rejects illegal base image transitions", () => {
    expect(() =>
      transitionBaseImageState("preparing", { type: "seal-complete" }),
    ).toThrow(/Illegal base image transition/u);
    expect(() => transitionBaseImageState("sealed", { type: "fail" })).toThrow(
      /Illegal base image transition/u,
    );
    expect(() =>
      transitionBaseImageState("retired", { type: "begin-retire" }),
    ).toThrow(/Illegal base image transition/u);
  });

  it("walks workspace instance lifecycle including unmount recovery and retire rollback", () => {
    let phase = transitionCowWorkspaceState("cloning", {
      type: "clone-complete",
    });

    expect(phase).toBe("mounting");
    phase = transitionCowWorkspaceState(phase, { type: "mount-complete" });
    expect(phase).toBe("registering");
    phase = transitionCowWorkspaceState(phase, { type: "register-complete" });
    expect(phase).toBe("ready");
    phase = transitionCowWorkspaceState(phase, { type: "unmounted-detected" });
    expect(phase).toBe("unmounted");
    phase = transitionCowWorkspaceState(phase, { type: "remount-complete" });
    expect(phase).toBe("ready");
    phase = transitionCowWorkspaceState(phase, { type: "begin-retire" });
    expect(phase).toBe("retiring");
    phase = transitionCowWorkspaceState(phase, { type: "retire-rollback" });
    expect(phase).toBe("ready");
    phase = transitionCowWorkspaceState(phase, { type: "begin-retire" });
    phase = transitionCowWorkspaceState(phase, { type: "retire-complete" });
    expect(phase).toBe("retired");
  });

  it("rejects illegal workspace instance transitions", () => {
    expect(() =>
      transitionCowWorkspaceState("cloning", { type: "register-complete" }),
    ).toThrow(/Illegal workspace transition/u);
    expect(() =>
      transitionCowWorkspaceState("retired", { type: "remount-complete" }),
    ).toThrow(/Illegal workspace transition/u);
    expect(() =>
      transitionCowWorkspaceState("unmounted", { type: "retire-rollback" }),
    ).toThrow(/Illegal workspace transition/u);
  });
});
