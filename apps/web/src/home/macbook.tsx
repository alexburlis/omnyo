import "./macbook.css";

import type { ReactNode } from "react";

export function MacBook({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={className ? `mac ${className}` : "mac"} data-anchor="mac">
      <div className="mac-body">
        <div className="mac-lid">
          <div className="mac-bezel">
            <div className="mac-screen">{children}</div>
          </div>
          <i className="mac-q" data-q="0" aria-hidden="true" />
          <i className="mac-q" data-q="1" aria-hidden="true" />
          <i className="mac-q" data-q="2" aria-hidden="true" />
          <i className="mac-q" data-q="3" aria-hidden="true" />
        </div>
        <div className="mac-base" aria-hidden="true">
          <div className="mac-deck">
            <div className="mac-keys" />
            <div className="mac-pad" />
          </div>
          <div className="mac-lip" />
        </div>
      </div>
      <div className="mac-shadow" aria-hidden="true" />
    </div>
  );
}
