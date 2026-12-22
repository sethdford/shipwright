// The ship's wheel. Its king spoke, the one with the rope around it, points at the check you picked.
const DEGREES = 18;

export function wheel(): void {
  const helm = document.querySelector<HTMLElement>("#helm");
  const rim = helm?.querySelector<HTMLElement>(".rim");
  const inputs = [...(helm?.querySelectorAll<HTMLInputElement>("input[name=check]") ?? [])];
  const panels = [...(helm?.querySelectorAll<HTMLElement>("[data-check]") ?? [])];
  if (!helm || !rim || !inputs.length) return;
  const middle = (inputs.length - 1) / 2;
  const turn = (degrees: number): void => helm.style.setProperty("--turn", `${degrees}deg`);

  const flip = (panel: HTMLElement, fixed: boolean): void => {
    for (const trial of panel.querySelectorAll<HTMLElement>("[data-trial]")) {
      trial.hidden = (trial.dataset.trial === "good") !== fixed;
    }
    const button = panel.querySelector<HTMLButtonElement>("[data-flip]");
    if (!button) return;
    button.hidden = false;
    button.dataset.fixed = String(fixed);
    button.textContent = fixed ? "Break it again" : "Fix that line";
  };
  const steer = (at: number): void => {
    turn((at - middle) * DEGREES);
    panels.forEach((panel, i) => {
      panel.hidden = i !== at;
      if (i === at) flip(panel, false);
    });
  };

  inputs.forEach((input, i) => input.addEventListener("change", () => steer(i)));
  for (const panel of panels) {
    const button = panel.querySelector<HTMLButtonElement>("[data-flip]");
    button?.addEventListener("click", () => flip(panel, button.dataset.fixed !== "true"));
  }
  steer(Math.max(0, inputs.findIndex((i) => i.checked)));

  // Take the wheel: drag it, and it settles on the nearest check.
  let held: { from: number; at: number; now: number } | null = null;
  const angle = (e: PointerEvent): number => {
    const box = rim.getBoundingClientRect();
    return (Math.atan2(e.clientY - box.top - box.height / 2, e.clientX - box.left - box.width / 2) * 180) / Math.PI;
  };
  rim.addEventListener("pointerdown", (e) => {
    const at = inputs.findIndex((i) => i.checked);
    held = { from: angle(e), at, now: at };
    rim.setPointerCapture(e.pointerId);
    helm.classList.add("held");
  });
  rim.addEventListener("pointermove", (e) => {
    if (!held) return;
    const by = ((angle(e) - held.from + 540) % 360) - 180;
    held.now = Math.min(inputs.length - 1, Math.max(0, held.at + by / DEGREES));
    turn((held.now - middle) * DEGREES);
  });
  const release = (): void => {
    if (!held) return;
    const at = Math.round(held.now);
    held = null;
    helm.classList.remove("held");
    const input = inputs[at];
    if (input) input.checked = true;
    steer(at);
  };
  rim.addEventListener("pointerup", release);
  rim.addEventListener("pointercancel", release);
}
