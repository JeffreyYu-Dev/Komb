import Phaser from "phaser";

type Child = Node | string | null | undefined | false;
type Props = {
  class?: string;
  on?: Partial<{
    [K in keyof HTMLElementEventMap]: (e: HTMLElementEventMap[K]) => void;
  }>;
} & Record<string, unknown>;

// Tiny element builder: h("button", { class: "...", on: { click } }, "Label").
// Strings become text nodes, so usernames can never inject HTML.
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "class") el.className = value as string;
    else if (key === "on") {
      for (const [event, fn] of Object.entries(value as object)) {
        el.addEventListener(event, fn as EventListener);
      }
    } else if (value !== undefined && value !== false) {
      (el as unknown as Record<string, unknown>)[key] = value;
    }
  }
  for (const child of children) {
    if (child) el.append(child);
  }
  return el;
}

// An HTML layer over the canvas that lives as long as the scene does.
export function mountOverlay(scene: Phaser.Scene): HTMLElement {
  const root = h("div", {
    class:
      // Children are centred with my-auto rather than justify-center, so a
      // screen taller than the window scrolls instead of losing its top.
      "pointer-events-auto absolute inset-0 flex flex-col items-center overflow-y-auto p-4 opacity-0 transition-opacity duration-200 [&>*]:my-auto",
  });
  document.getElementById("ui")!.append(root);
  requestAnimationFrame(() => root.classList.remove("opacity-0"));
  scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => root.remove());
  return root;
}

/** Fade the overlay out alongside the camera fade. */
export function fadeOverlay(root: HTMLElement) {
  root.classList.add("opacity-0", "pointer-events-none");
}
