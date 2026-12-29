import { parse, type DefaultTreeAdapterTypes as Tree } from "parse5";
import type { ElementPatch, ElementTarget } from "./chat-schema";
import { foundations } from "./design-system";
import { escapeHtml } from "./specimens";
import type { DesignSystem } from "./types";

type Span = { startOffset: number; endOffset: number };
type Field = Span & { value: string; attr?: string };
export type Inspectable = Omit<ElementTarget, "patch"> & {
  label: string;
  text?: Field;
  style?: Field;
  instance: boolean;
};

const supported = new Set(
  "a article aside b blockquote button code dd details div dl dt em fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header i img input label legend li main nav ol p pre section small span strong summary table tbody td th thead time tr ul".split(
    " ",
  ),
);
const unavailable = "This content is generated or ambiguous. Pick an authored element instead.";

function attribute(node: Tree.Element, name: string): Field {
  const loc = node.sourceCodeLocation!;
  const span = loc.attrs?.[name];
  const value = node.attrs.find((a) => a.name === name)?.value ?? "";
  const insert = loc.startOffset + node.tagName.length + 1;

  return {
    startOffset: span?.startOffset ?? insert,
    endOffset: span?.endOffset ?? insert,
    value,
    attr: name,
  };
}

function plainText(node: Tree.Element): Field | undefined {
  const child = node.childNodes[0];
  const loc = node.sourceCodeLocation!;

  if (
    node.childNodes.length !== 1 ||
    !("value" in child) ||
    !loc.endTag ||
    child.sourceCodeLocation?.startOffset !== loc.startTag?.endOffset ||
    child.sourceCodeLocation?.endOffset !== loc.endTag.startOffset
  )
    return;

  return { ...child.sourceCodeLocation, value: child.value };
}

// Only a single literal slot or text prop can be overridden on the instance.
// Never patch a definition or guess which of several expansions a click meant.
function instanceText(node: Tree.Element, html: string): Field | undefined {
  const root = html.trim().match(/^<([a-z]+)(?:\s[^<>]*)?>(.*?)<\/\1>$/is);

  if (!root || !supported.has(root[1].toLowerCase())) return;

  if (/^\s*<slot\s*\/?>(?:\s*<\/slot>)?\s*$/i.test(root[2])) return plainText(node);

  const prop = root[2].trim().match(/^\{\{\s*(label|text|title)\s*(?:\|([^|}]*))?\}\}$/i);

  if (!prop || html.indexOf("{{") !== html.lastIndexOf("{{")) return;

  const field = attribute(node, prop[1].toLowerCase());

  if (field.startOffset === field.endOffset) field.value = prop[2]?.trim() ?? "";

  return field;
}

function* authoredElements(source: string) {
  const options = { sourceCodeLocationInfo: true };
  const doc = parse(source, options);
  const stack: Tree.ChildNode[] = [...doc.childNodes].reverse();

  while (stack.length) {
    const node = stack.pop()!;

    if (!("tagName" in node) || node.namespaceURI !== "http://www.w3.org/1999/xhtml") continue;

    const tag = node.tagName;
    const instance = tag.startsWith("x-");
    const start = node.sourceCodeLocation?.startTag;

    if (!instance) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]);
    }

    if (!start || (!instance && !supported.has(tag))) continue;

    yield { node, tag, instance, offset: start.startOffset };
  }
}

export function inspectElements(source: string, design: DesignSystem): Map<number, Inspectable> {
  const defs = new Map(design.components.map((c) => [c.tag, c.html]));
  const elements = new Map<number, Inspectable>();
  const seen = new Set<number>();
  const counts = new Map<string, number>();

  for (const { node, tag, instance, offset } of authoredElements(source)) {
    if (seen.has(offset)) {
      elements.delete(offset);
      continue;
    }

    seen.add(offset);
    const text = instance ? instanceText(node, defs.get(tag) ?? "") : plainText(node);
    const count = (counts.get(tag) ?? 0) + 1;

    counts.set(tag, count);
    elements.set(offset, {
      offset,
      tag,
      instance,
      label: tag + " " + count + (text?.value.trim() ? " · " + text.value.trim().slice(0, 60) : ""),
      text,
      style: instance ? undefined : attribute(node, "style"),
    });
  }

  return elements;
}

export function cssValue(value: string | number): string {
  if (typeof value === "number") return value + "px";

  return value.startsWith("--") ? "var(" + value + ")" : value;
}

function replaceField(source: string, field: Field | undefined, value: string): string {
  if (!field) throw new Error(unavailable);

  const escaped = escapeHtml(value);
  const prefix = field.startOffset === field.endOffset ? " " : "";
  const next = field.attr ? prefix + field.attr + '="' + escaped + '"' : escaped;

  return source.slice(0, field.startOffset) + next + source.slice(field.endOffset);
}

export function editElement(
  source: string,
  design: DesignSystem,
  item: Inspectable,
  patch: ElementPatch,
): string {
  const { text, color, padding } = patch;
  let next = source;

  if (text !== undefined && text !== item.text?.value) next = replaceField(next, item.text, text);

  if (color === undefined && padding === undefined) return next;

  if (!item.style) throw new Error("Shared styles cannot be changed on this instance.");

  const style = updatedStyle(item.style.value, design, patch);

  return replaceField(next, item.style, style);
}

function updatedStyle(
  original: string,
  design: DesignSystem,
  { color, padding }: ElementPatch,
): string {
  const tokens = new Set(foundations(design.tokens).tokens.map((t) => t.name));
  let style = original.trimEnd();

  for (const [name, value] of Object.entries({ color, padding })) {
    if (value === undefined) continue;

    if (typeof value === "string" && value.startsWith("--") && !tokens.has(value))
      throw new Error("That token is unavailable. Pick a token from this file.");

    if (style && !style.endsWith(";")) style += ";";

    style += name + ":" + cssValue(value) + ";";
  }

  return style;
}
