"use client";

import clsx from "clsx";
import { forwardRef, useId } from "react";

export interface GlassInputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  hint?: string;
  /** Added to the element around the label, field and hint. className styles the field. */
  wrapperClassName?: string;
}

export const GlassInput = forwardRef<HTMLInputElement, GlassInputProps>(
  (
    {
      className,
      id,
      label,
      hint,
      type = "text",
      wrapperClassName,
      "aria-describedby": describedBy,
      ...props
    },
    ref,
  ) => {
    const generatedId = useId();
    const inputId = id ?? `lg-input-${generatedId}`;
    const hintId = `${inputId}-hint`;

    const descriptionIds = [describedBy, hint ? hintId : null]
      .filter(Boolean)
      .join(" ");

    return (
      <span className={clsx("lg-field", wrapperClassName)}>
        {label ? (
          <label htmlFor={inputId} className="lg-field-label">
            {label}
          </label>
        ) : null}
        <input
          {...props}
          id={inputId}
          ref={ref}
          type={type}
          aria-describedby={descriptionIds || undefined}
          data-lg-refraction="none"
          className={clsx("lg-input", className)}
        />
        {hint ? (
          <span id={hintId} className="lg-field-hint">
            {hint}
          </span>
        ) : null}
      </span>
    );
  },
);

GlassInput.displayName = "GlassInput";
