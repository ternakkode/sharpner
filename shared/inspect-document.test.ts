import { expect, it } from "vitest";
import { inspectDocument, inspectReply } from "./inspect-document";
import { inspectElements } from "./inspect";
import { frameDocument } from "./types";

it("maps only the disposable projection and gates scripts before authored bytes", () => {
  const source = "<button>Open</button><script>run()</script>";
  const design = { components: [], tokens: "" };
  const doc = inspectDocument(
    source,
    inspectElements(source, design),
    design,
    "http://localhost:5320",
    "test",
  ).replaceAll("&#39;", "'");

  expect(doc).toMatch(/script-src 'nonce-[a-f0-9-]+'/);
  expect(doc).not.toContain("script-src 'unsafe-inline'");
  expect(doc.indexOf("connect-src 'none'")).toBeLessThan(doc.indexOf("<script>run()"));
  expect(doc).toMatch(/<button data-sp-[a-f0-9-]+="0">/);
  expect(frameDocument(source)).toContain(source);
  expect(frameDocument(source)).not.toContain("nonce=");
});

it("accepts only well-formed picks from the current opaque document and channel", () => {
  const source = {} as Window;
  const data = { type: "inspect-pick", offset: 0, color: "#123456", padding: 0, token: "abc" };
  const event = { source, data } as MessageEvent;

  expect(inspectReply(event, source, "abc")).toBe(data);
  expect(inspectReply(event, {} as Window, "abc")).toBeNull();
  expect(inspectReply(event, null, "abc")).toBeNull();
  expect(inspectReply(event, source, "stale")).toBeNull();
  data.offset = NaN;
  expect(inspectReply(event, source, "abc")).toBeNull();
});
