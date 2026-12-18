export const FOCUS_RING_CLASS =
  "outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring/80";

export const INSET_FOCUS_RING_CLASS =
  "outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring/80";

export const FIELD_FOCUS_RING_CLASS =
  "outline-none focus-visible:border-ring focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-ring/35";

/** Follows `aria-invalid`, so a field turns red when it says it is wrong. */
export const FIELD_INVALID_CLASS =
  "aria-invalid:border-destructive aria-invalid:focus-visible:border-destructive aria-invalid:focus-visible:outline-destructive/35";

/** Follows the `readonly` attribute. `:read-only` also matches a disabled field and a file field. */
export const FIELD_READ_ONLY_CLASS =
  "[&[readonly]]:border-border-hairline [&[readonly]]:bg-surface-recessed";
