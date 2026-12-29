import { expect, it } from "vitest";
import { inspectElements, editElement } from "./inspect";
import { elementPatch } from "./chat-schema";

const design = {
  tokens: "@theme { --color-ink: #351271; --spacing-note: 14px; }",
  components: [
    { tag: "x-action", html: "<button><slot></slot></button>" },
    { tag: "x-prop", html: "<button>{{label|Default}}</button>" },
    { tag: "x-list", html: "<div><slot/><slot/></div>" },
  ],
};

it("edits only the second identical button without serializing surrounding markup", () => {
  const button = "<button style='border:0' title='>'>A &amp; B</button>";
  const source = "<!-- 😃 -->" + button.repeat(2);
  const items = inspectElements(source, design);
  const second = items.get(source.lastIndexOf(button))!;

  expect(second.text?.value).toBe("A & B");
  expect(
    editElement(source, design, second, {
      color: "--color-ink",
      padding: "--spacing-note",
      text: "</button><script>$&",
    }),
  ).toBe(
    "<!-- 😃 -->" +
      button +
      "<button style=\"border:0;color:var(--color-ink);padding:var(--spacing-note);\" title='>'>&lt;/button&gt;&lt;script&gt;$&amp;</button>",
  );
  expect(() => editElement(source, design, second, { color: "--color-missing" })).toThrow(/token/);
});

it("limits shared edits to an unambiguous instance slot or direct text prop", () => {
  const one = "<x-action>One</x-action>";
  const source = one.repeat(2) + '<x-prop label="Test"></x-prop><x-list>Text</x-list>';
  const items = inspectElements(source, design);
  const second = items.get(one.length)!;

  expect(editElement(source, design, second, { text: "Two" })).toBe(
    one + source.slice(one.length).replace("One", "Two"),
  );
  expect(editElement(source, design, items.get(one.length * 2)!, { text: '"><script>' })).toContain(
    'label="&quot;&gt;&lt;script&gt;"',
  );
  expect(() => editElement(source, design, second, { padding: 4 })).toThrow(/Shared/);
  expect(items.get(source.indexOf("<x-list"))?.text).toBeUndefined();
  expect(design.components[0].html).toBe("<button><slot></slot></button>");
});

it("does not map generated HTML or replace a card’s children", () => {
  const source =
    '<article><script>write("<button>Open</button>")</script><label>Open</label></article>';
  const items = inspectElements(source, design);

  expect([...items.keys()]).toEqual([0, source.indexOf("<label>")]);
  expect(() => editElement(source, design, items.get(0)!, { text: "clear" })).toThrow(/ambiguous/);
  expect(editElement(source, design, items.get(0)!, { padding: 0, color: "#aabbcc" })).toBe(
    source.replace("<article>", '<article style="color:#aabbcc;padding:0px;">'),
  );

  for (const value of [
    { padding: -1 },
    { color: "red;display:none" },
    { html: "<p>" },
    { text: "\0" },
  ])
    expect(elementPatch.safeParse(value).success).toBe(false);
});
