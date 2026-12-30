import "./home-send-transition.css";

const NAME_PREFIX = "omnyo-home-send-";

export function homeSendTransitionName(paneId: string): string {
  return `${NAME_PREFIX}${paneId.replace(/[^A-Za-z0-9_-]/gu, "-")}`;
}

export function runHomeSendTransition({
  navigate,
}: {
  paneId: string;
  source: HTMLElement | null;
  threadId: string;
  navigate: () => void;
}): void {
  navigate();
}

export function arriveFromHomeSend(
  _threadId: string,
  _target: HTMLElement | null,
): void {}
