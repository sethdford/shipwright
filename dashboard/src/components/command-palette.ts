// Command palette (Cmd+K / Ctrl+K): a combobox over a listbox, with aria-activedescendant
// so focus stays in the input. Lists destinations, runs by number or title, and actions.

import {
  type Command,
  type CommandKind,
  filterCommands,
} from "./command-palette-data";
import { openDialog } from "./ui/dialog";
import { h } from "./ui/dom";
import { kbd } from "./ui/kbd";

export {
  buildCommands,
  type Command,
  type CommandContext,
  type CommandKind,
  filterCommands,
  scoreMatch,
} from "./command-palette-data";

const KIND_LABEL: Record<CommandKind, string> = {
  destination: "Go to",
  run: "Run",
  action: "Action",
};

export interface Palette {
  open(): void;
  close(): void;
  toggle(): void;
  isOpen(): boolean;
}

function setActiveOption(
  list: HTMLElement,
  input: HTMLInputElement,
  index: number,
): void {
  const opts = list.querySelectorAll<HTMLElement>('[role="option"]');
  opts.forEach((o, j) => { o.setAttribute("aria-selected", String(j === index)); });
  const active = opts[index];
  if (active) {
    input.setAttribute("aria-activedescendant", active.id);
    if (typeof active.scrollIntoView === "function") {
      active.scrollIntoView({ block: "nearest" });
    }
  } else {
    input.removeAttribute("aria-activedescendant");
  }
}

function renderPaletteItems(
  list: HTMLElement,
  items: Command[],
  runAt: (i: number) => void,
  hoverAt: (i: number) => void,
): void {
  list.replaceChildren(
    ...items.map((c, i) =>
      h(
        "li",
        {
          id: "palette-opt-" + i,
          role: "option",
          class: "pal-item" + (c.danger ? " is-danger" : ""),
          "aria-selected": "false",
          onclick: () => runAt(i),
          onmousemove: () => hoverAt(i),
        },
        h("span", { class: "pal-label", text: c.label }),
        c.keys
          ? kbd(...c.keys)
          : h("span", { class: "pal-kind", text: KIND_LABEL[c.kind] }),
      ),
    ),
  );
  if (!items.length) {
    list.append(
      h("li", {
        class: "pal-empty",
        role: "presentation",
        text: "No matches. Try a run number or a destination.",
      }),
    );
  }
}

function bindPaletteKeys(
  input: HTMLInputElement,
  state: {
    count: () => number;
    index: () => number;
    setIndex: (i: number) => void;
    runAt: (i: number) => void;
  },
): void {
  input.addEventListener("keydown", (e) => {
    const n = state.count();
    if (e.key === "ArrowDown" && n) state.setIndex((state.index() + 1) % n);
    else if (e.key === "ArrowUp" && n)
      state.setIndex((state.index() - 1 + n) % n);
    else if (e.key === "Home" && n && e.ctrlKey) state.setIndex(0);
    else if (e.key === "End" && n && e.ctrlKey) state.setIndex(n - 1);
    else if (e.key === "Enter") state.runAt(state.index());
    else return;
    e.preventDefault();
  });
}

function runCommandOnClose(
  dlg: HTMLDialogElement,
  cmd: Command | undefined,
): void {
  if (!cmd) return;
  dlg.addEventListener("close", () => cmd.run(), { once: true });
  dlg.close();
}

function createPaletteHandle(
  dlg: HTMLDialogElement,
  input: HTMLInputElement,
  onOpen: () => void,
): Palette {
  const open = () => {
    if (dlg.open) return;
    onOpen();
    openDialog(dlg);
    input.focus();
  };
  const close = () => dlg.open && dlg.close();
  return {
    open,
    close,
    toggle: () => (dlg.open ? close() : open()),
    isOpen: () => dlg.open,
  };
}

function mountPalette(
  dlg: HTMLDialogElement,
  input: HTMLInputElement,
  list: HTMLElement,
  getCommands: () => Command[],
): Palette {
  let items: Command[] = [];
  let index = 0;
  let commands: Command[] = [];
  const setIndex = (i: number) => {
    index = i;
    setActiveOption(list, input, i);
  };
  const runAt = (i: number) => runCommandOnClose(dlg, items[i]);
  const render = () => {
    items = filterCommands(commands, input.value);
    renderPaletteItems(list, items, runAt, (i) => index !== i && setIndex(i));
    input.setAttribute("aria-expanded", String(items.length > 0));
    setIndex(items.length ? 0 : -1);
  };
  input.addEventListener("input", render);
  bindPaletteKeys(input, {
    count: () => items.length,
    index: () => index,
    setIndex,
    runAt,
  });
  return createPaletteHandle(dlg, input, () => {
    commands = getCommands();
    input.value = "";
    render();
  });
}

/** Wires the static palette markup in index.html. */
export function setupCommandPalette(getCommands: () => Command[]): Palette {
  const dlg = document.getElementById("palette") as HTMLDialogElement | null;
  const input = document.getElementById(
    "palette-input",
  ) as HTMLInputElement | null;
  const list = document.getElementById("palette-list");
  if (!dlg || !input || !list) {
    const noop = () => {};
    return { open: noop, close: noop, toggle: noop, isOpen: () => false };
  }
  return mountPalette(dlg, input, list, getCommands);
}
