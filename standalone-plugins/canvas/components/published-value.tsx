import { memo, useState } from "react";

export const PublishedValue = memo(function PublishedValue({ value }: { value: string }) {
  const [mark, setMark] = useState({ value, changed: false });

  if (mark.value !== value) setMark({ value, changed: true });

  return (
    <span
      className="cnv-published-value"
      data-value-changed={mark.changed || undefined}
      onPointerEnter={() => {
        if (mark.changed) setMark({ value, changed: false });
      }}
    >
      {value}
    </span>
  );
});
