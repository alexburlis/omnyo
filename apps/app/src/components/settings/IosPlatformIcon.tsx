import { AppleMark } from "@omnyo/shared-ui/machine-platform-icon";

export function IosPlatformIcon() {
  return (
    <span className="flex size-5 shrink-0 items-center justify-center">
      <svg
        viewBox="0 0 24 24"
        width={16}
        height={16}
        fill="currentColor"
        aria-hidden="true"
        className="block -translate-y-px"
      >
        <AppleMark />
      </svg>
    </span>
  );
}
