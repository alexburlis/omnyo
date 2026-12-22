import { useRef, type ComponentProps } from "react";
import { cn } from "@omnyo/shared-ui/lib/utils";

export function GlassButton({
  children,
  className,
  onPointerDown,
  onKeyDown,
  ...props
}: ComponentProps<"button">) {
  const bloomRef = useRef<HTMLSpanElement>(null);

  function bloom(target: HTMLButtonElement, x: number, y: number) {
    const element = bloomRef.current;

    if (
      !element ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    )
      return;

    element.style.setProperty("--lg-bloom-x", `${x}px`);
    element.style.setProperty("--lg-bloom-y", `${y}px`);
    element.style.setProperty(
      "--lg-bloom-size",
      `${Math.max(target.offsetWidth, target.offsetHeight) * 2.4}px`,
    );
    element.animate?.(
      [
        { opacity: 0, transform: "scale(0.08)" },
        { opacity: 1, transform: "scale(0.42)", offset: 0.16 },
        { opacity: 0, transform: "scale(1)" },
      ],
      { duration: 720, easing: "cubic-bezier(0.22, 0.8, 0.3, 1)" },
    );
  }

  return (
    <button
      type="button"
      {...props}
      className={cn("lg-button lg-button--soft lg-button--sm", className)}
      data-lg-preset="control"
      onPointerDown={(event) => {
        onPointerDown?.(event);

        if (event.defaultPrevented || event.button !== 0) return;
        const target = event.currentTarget;
        const bounds = target.getBoundingClientRect();
        const scale = bounds.width / Math.max(target.offsetWidth, 1) || 1;
        bloom(
          target,
          (event.clientX - bounds.left) / scale,
          (event.clientY - bounds.top) / scale,
        );
      }}
      onKeyDown={(event) => {
        onKeyDown?.(event);

        if (
          event.defaultPrevented ||
          event.repeat ||
          (event.key !== " " && event.key !== "Enter")
        )
          return;
        const target = event.currentTarget;
        bloom(target, target.offsetWidth / 2, target.offsetHeight / 2);
      }}
    >
      <span className="lg-button__layers" aria-hidden="true">
        <span className="lg-button__distortion" />
        <span className="lg-button__tint" />
        <span className="lg-button__shine" />
        <span ref={bloomRef} className="lg-button__bloom" />
        <span className="lg-button__rim" />
      </span>
      <span className="lg-button__label">{children}</span>
    </button>
  );
}
