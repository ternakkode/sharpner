/** A session keeps at most this many characters per visited frame. */
export const inputLimit = 16_384;

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** Serialized into a flow's sandbox. Only native control values cross visits, never markup or events. */
function rememberInputs(token: string, previous: string, limit: number) {
  const host = parent;
  const controls = () =>
    document.querySelectorAll(
      "input:not([type]),input[type=text],input[type=search],input[type=radio],input[type=checkbox],textarea,select:not([multiple])",
    ) as NodeListOf<Control>;
  const checkable = (type: string) => type === "checkbox" || type === "radio";
  const key = (el: Control, index: number) =>
    JSON.stringify([index, el.type, el.id, el.name, checkable(el.type) ? el.value : ""]);

  const save = (event: Event) => {
    if (!event.isTrusted) return;

    const entries: [string, string | boolean][] = [];

    controls().forEach((el, index) => {
      if (index >= 100 || el.value.length > 2048) return;

      entries.push([
        key(el, index),
        checkable(el.type) ? (el as HTMLInputElement).checked : el.value,
      ]);
    });
    const values = JSON.stringify(entries);

    host.postMessage(
      { type: "sharpner:flow-inputs", token, values: values.length <= limit ? values : "" },
      "*",
    );
  };

  addEventListener("input", save, true);
  addEventListener("change", save, true);

  if (!previous) return;

  addEventListener(
    "load",
    () => {
      try {
        const entries = new Map<string, string | boolean>(JSON.parse(previous));

        controls().forEach((el, index) => {
          const value = entries.get(key(el, index));

          if (typeof value === "boolean" && checkable(el.type))
            (el as HTMLInputElement).checked = value;
          else if (typeof value === "string" && !checkable(el.type)) el.value = value;
        });
      } catch {
        /* Ignore an invalid snapshot from the previous sandbox. */
      }
    },
    { once: true },
  );
}

export function flowInputScript(token: string, previous: string): string {
  const args = JSON.stringify([token, previous, inputLimit]).replace(/</g, "\\u003c");

  return `<script>(${rememberInputs.toString()})(...${args})</script>`;
}

export function flowInputs(
  event: MessageEvent,
  source: Window | null,
  token: string,
): string | null {
  const data = event.data;

  if (
    !source ||
    event.source !== source ||
    data?.token !== token ||
    data.type !== "sharpner:flow-inputs"
  )
    return null;

  return typeof data.values === "string" && data.values.length <= inputLimit ? data.values : null;
}
