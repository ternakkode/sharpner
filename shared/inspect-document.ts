import { sandboxHead } from "./interaction-document";
import { frameDocument, type DesignSystem } from "./types";
import type { Inspectable } from "./inspect";

type PickMessage = { type: "inspect-pick"; offset: number; color: string; padding: number };
type Reply = PickMessage | { type: "inspect-exit" } | { type: "inspect-ready" };

export function inspectReply(
  event: MessageEvent,
  source: MessageEventSource | null,
  token: string,
): Reply | null {
  const data = event.data;

  if (!source || event.source !== source || data?.token !== token) return null;

  if (data.type === "inspect-ready" || data.type === "inspect-exit") return data;

  return data.type === "inspect-pick" &&
    Number.isSafeInteger(data.offset) &&
    typeof data.color === "string" &&
    /^#[a-f0-9]{6}$/.test(data.color) &&
    Number.isFinite(data.padding)
    ? data
    : null;
}

// This function is serialized into the opaque document. The parent only accepts
// an offset it independently mapped. No authored script runs in this projection.
// oxlint-disable-next-line max-lines-per-function -- The serialized bridge must contain all its event handlers and share their selection state.
function inspectBridge(token: string, marker: string) {
  const host = parent;
  const selector = "[" + marker + "]";
  const box = (el: HTMLElement) =>
    el.localName.startsWith("x-") ? ((el.firstElementChild as HTMLElement) ?? el) : el;
  let hover: HTMLElement | null = null;
  let picked: HTMLElement | null = null;
  let reset = () => {};

  function highlight(el: HTMLElement | null) {
    if (hover) box(hover).removeAttribute("data-sp-hover");

    hover = el;

    if (hover) box(hover).setAttribute("data-sp-hover", "");
  }

  function pick(el: HTMLElement | null) {
    reset();
    picked = el;
    const target = el && box(el);
    const style = target && getComputedStyle(target);
    const rgb = style?.color.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
    const color = rgb
      ? "#" +
        rgb
          .slice(1)
          .map((v) => Number(v).toString(16).padStart(2, "0"))
          .join("")
      : "#000000";
    const padding = Math.round(parseFloat(style?.paddingTop ?? "0"));

    if (target) {
      const css = target.getAttribute("style");
      const content = [...target.childNodes];

      target.setAttribute("data-sp-pick", "");
      reset = () => {
        target.removeAttribute("data-sp-pick");

        if (css === null) target.removeAttribute("style");
        else target.setAttribute("style", css);

        if (!target.firstChild?.isSameNode(content[0] ?? null)) target.replaceChildren(...content);
      };
    }

    host.postMessage(
      {
        type: "inspect-pick",
        token,
        offset: el ? Number(el.getAttribute(marker)) : -1,
        color,
        padding,
      },
      "*",
    );
  }

  function mapped(event: Event) {
    const target = event.target;

    if (!(target instanceof Element)) return null;

    const el = target.closest<HTMLElement>(selector);

    if (el !== target && !el?.localName.startsWith("x-") && !(target instanceof SVGElement))
      return null;

    return el;
  }

  addEventListener("pointermove", (event) => highlight(mapped(event)), true);
  addEventListener("pointerdown", (event) => highlight(mapped(event)), true);
  addEventListener("pointerout", (event) => {
    if (!event.relatedTarget) highlight(null);
  });
  addEventListener(
    "click",
    (event) => {
      event.preventDefault();
      pick(mapped(event));
    },
    true,
  );
  addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Tab") return;

      event.preventDefault();

      if (event.key === "Escape") host.postMessage({ type: "inspect-exit", token }, "*");

      if (["Enter", " "].includes(event.key)) pick(hover ?? picked);

      if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(event.key)) return;

      const list = [...document.querySelectorAll<HTMLElement>(selector)].filter(
        (el) => box(el).getClientRects().length,
      );
      const index = list.findIndex((el) => el === (hover ?? picked));
      const forward = ["ArrowDown", "ArrowRight"].includes(event.key);

      if (!list.length) return;

      const start = index < 0 && !forward ? 0 : index;
      const next = (start + (forward ? 1 : -1) + list.length) % list.length;

      highlight(list[next]);

      if (hover) box(hover).scrollIntoView({ block: "nearest", inline: "nearest" });
    },
    true,
  );
  addEventListener("message", (event) => {
    const data = event.data;

    if (
      event.source !== host ||
      data?.token !== token ||
      data.type !== "inspect-preview" ||
      !picked ||
      Number(picked.getAttribute(marker)) !== data.offset
    )
      return;

    reset();
    const target = box(picked);

    target.setAttribute("data-sp-pick", "");

    if (data.text !== undefined) target.textContent = data.text;

    if (data.color) target.style.color = data.color;

    if (data.padding) target.style.padding = data.padding;
  });
  addEventListener("DOMContentLoaded", () => {
    setTimeout(() => {
      for (const el of document.querySelectorAll<HTMLElement>(
        "a,button,input,textarea,select,[tabindex],[contenteditable]",
      )) {
        el.tabIndex = -1;
        el.removeAttribute("autofocus");
        el.removeAttribute("contenteditable");

        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.readOnly = true;
      }

      host.postMessage({ type: "inspect-ready", token }, "*");
    }, 0);
  });
}

export function inspectDocument(
  source: string,
  elements: Map<number, Inspectable>,
  design: DesignSystem,
  base: string,
  token: string,
): string {
  const nonce = crypto.randomUUID();
  const marker = "data-sp-" + nonce;
  const parts: string[] = [];
  let at = 0;

  for (const { offset, tag } of [...elements.values()].sort((a, b) => a.offset - b.offset)) {
    const insert = offset + 1 + tag.length;

    parts.push(source.slice(at, insert), " " + marker + '="' + offset + '"');
    at = insert;
  }

  parts.push(source.slice(at));
  const args = JSON.stringify([token, marker]).replace(/</g, "\\u003c");

  return (
    sandboxHead(base, nonce) +
    `<script nonce="${nonce}">(${inspectBridge.toString()})(...${args})</script>` +
    `<style>*{cursor:crosshair!important;user-select:none!important;caret-color:transparent!important}
    [data-sp-hover]{outline:2px dashed #2563eb!important;outline-offset:-2px!important}
    [data-sp-pick]{outline:3px solid #2563eb!important;outline-offset:-3px!important}</style>` +
    frameDocument(parts.join(""), { design, inspectNonce: nonce })
  );
}
