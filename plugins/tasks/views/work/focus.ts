import {
  FOCUS_RING_CLASS,
  INSET_FOCUS_RING_CLASS,
} from "@/components/ui/focus-ring";

/**
 * INVARIANT: the shared ring classes pair `outline-none` with
 * `focus-visible:outline-2`; under Tailwind v4 the outline style stays `none`,
 * so Work restores `solid` on the elements and shared controls it renders.
 */
export const WORK_OUTLINE_SOLID_CLASS = "focus-visible:outline-solid";

export const WORK_FOCUS_RING_CLASS = `${FOCUS_RING_CLASS} ${WORK_OUTLINE_SOLID_CLASS}`;

export const WORK_INSET_FOCUS_RING_CLASS = `${INSET_FOCUS_RING_CLASS} ${WORK_OUTLINE_SOLID_CLASS}`;

/**
 * Restores the solid outline on shared segments and checkboxes, which take no
 * className from Work. Set it on the pane root, the sidebar root and every
 * Work popover's content, because popovers render in a portal outside the pane.
 * It targets roles only, so text fields keep their single field ring.
 */
export const WORK_FOCUS_SCOPE_CLASS =
  "[&_[role=radiogroup]>[role=radio]:focus-visible]:outline-solid [&_button[role=checkbox]:focus-visible]:outline-solid";

/** The shared dialog's close button is its content's only direct button child and takes no className. */
export const WORK_DIALOG_FOCUS_SCOPE_CLASS =
  "[&>button:focus-visible]:outline-solid";
