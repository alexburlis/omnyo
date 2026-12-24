import type { ReactNode } from "react";

export function ComposerUpperChrome({ children }: { children: ReactNode }) {
  return (
    <div data-composer-upper-chrome="">
      <div data-composer-upper-chrome-clip="">
        <div
          data-composer-upper-chrome-content=""
          className="relative flex min-w-0 flex-col"
        >
          {children}
        </div>
      </div>
    </div>
  );
}
