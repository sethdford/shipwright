/**
 * Marks a control unavailable with a reason, or available again when no reason is given.
 * Uses aria-disabled so the control stays focusable and its reason (title) stays reachable;
 * click handlers check aria-disabled before acting.
 */
export function setDisabled(el: HTMLElement, reason?: string): void {
  if (reason) {
    el.setAttribute("aria-disabled", "true");
    el.title = reason;
  } else {
    el.removeAttribute("aria-disabled");
    el.removeAttribute("title");
  }
}
