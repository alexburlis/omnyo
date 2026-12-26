import {
  createContext,
  type ComponentPropsWithoutRef,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useSecondTick } from "@/hooks/useSecondTick";
import { useDocumentVisible } from "@/lib/document-visibility";

const ProgressVisible = createContext(true);

export function useProgressTick() {
  return useSecondTick(useContext(ProgressVisible));
}

export function LiveProgress(props: ComponentPropsWithoutRef<"div">) {
  const ref = useRef<HTMLDivElement>(null);
  const [intersecting, setIntersecting] = useState(true);
  const visible = useDocumentVisible() && intersecting;

  useEffect(() => {
    const row = ref.current;

    if (!row || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver((entries) => {
      const latest = entries.at(-1);

      if (latest) setIntersecting(latest.isIntersecting);
    });

    observer.observe(row);

    return () => observer.disconnect();
  }, []);

  return (
    <ProgressVisible.Provider value={visible}>
      <div
        {...props}
        ref={ref}
        data-progress-paused={visible ? undefined : ""}
      />
    </ProgressVisible.Provider>
  );
}
