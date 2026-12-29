import { expect, it } from "vitest";
import { flowInputs, inputLimit } from "./flow-inputs";
import { interactionDocument } from "./interaction-document";

it("keeps local inputs scoped to one window and token and never parses prior values as markup", () => {
  const source = {} as Window;
  const token = "test";
  const values = "</script><script>unexpected()</script>";
  const data = { type: "sharpner:flow-inputs", token, values };
  const event = { source, data } as MessageEvent;

  expect(flowInputs(event, source, token)).toBe(values);
  expect(flowInputs(event, {} as Window, token)).toBeNull();
  expect(flowInputs(event, source, "new")).toBeNull();
  data.values = "a".repeat(inputLimit + 1);
  expect(flowInputs(event, source, token)).toBeNull();
  const options = { token, base: "http://localhost", design: { tokens: "", components: [] } };

  expect(interactionDocument("", options)).not.toContain("sharpner:flow-inputs");
  const doc = interactionDocument("", { ...options, flowInputs: values });

  expect(doc).not.toContain(values);
  expect(doc.indexOf("sharpner:flow-inputs")).toBeGreaterThan(
    doc.indexOf("data-sharpner-playback-bridge"),
  );
});
