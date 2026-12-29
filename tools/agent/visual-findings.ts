export type Finding = {
  rule:
    | "horizontalOverflow"
    | "clipping"
    | "component"
    | "token"
    | "rawColor"
    | "script"
    | "rowHeight";
  target: string;
  expected: string | number;
  actual: string | number;
  detail: string;
  severity: "error" | "advice";
};

export type Measurements = {
  findings: Finding[];
  text: string;
  rowHeight?: number;
  structure?: string;
};

// Serialized by Puppeteer. Keep all DOM access inside this function.
export function measure(compareLayouts = false): Measurements {
  const elements = document.querySelectorAll("*");

  if (elements.length > 5000) throw new Error("Too many elements");

  const findings: Finding[] = [];
  const actual = document.documentElement.scrollWidth;

  if (actual > innerWidth + 2)
    findings.push({
      rule: "horizontalOverflow",
      severity: "error",
      target: "viewport",
      actual,
      expected: innerWidth,
      detail: `Horizontal overflow of ${actual - innerWidth}px.`,
    });

  const unknown = new Set<string>();

  for (const el of elements) {
    if (el.localName.startsWith("x-") && !customElements.get(el.localName))
      unknown.add(el.localName);

    checkClipping(el);
  }

  for (const tag of unknown)
    findings.push({
      rule: "component",
      severity: "error",
      target: tag,
      expected: "defined",
      actual: "unknown",
      detail: `Unknown component <${tag}>.`,
    });
  const text = document.body.innerText.replace(/\s+/g, " ").trim();

  if (findings.length > 100 || text.length > 400_000) throw new Error("Draft too large");

  return {
    findings,
    text,
    rowHeight: uniformRows(),
    structure: compareLayouts ? layoutStructure() : undefined,
  };

  function layoutStructure(): string {
    const groups: string[] = [];

    for (const element of elements) {
      if (element.childElementCount < 2 || !element.getClientRects().length) continue;

      const style = getComputedStyle(element);
      const direction = style.display.includes("flex") ? style.flexDirection : "";
      const columns = style.display.includes("grid")
        ? style.gridTemplateColumns.split(" ").length
        : "";

      groups.push([style.display, direction, columns, element.childElementCount].join("/"));
    }

    return JSON.stringify(groups);
  }

  function checkClipping(el: Element) {
    const style = getComputedStyle(el);

    if (!canClip(el, style)) return;

    const label = (
      el.id ? `#${el.id}` : el.localName + (el.classList[0] ? `.${el.classList[0]}` : "")
    ).slice(0, 60);

    for (const [axis, mode, actual, expected] of [
      ["horizontal", style.overflowX, el.scrollWidth, el.clientWidth],
      ["vertical", style.overflowY, el.scrollHeight, el.clientHeight],
    ] as const) {
      if ((mode === "hidden" || mode === "clip") && actual > expected + 2)
        findings.push({
          rule: "clipping",
          severity: "error",
          target: `${label} (${axis})`,
          expected,
          actual,
          detail: `${label} clips content ${axis}ly by ${actual - expected}px.`,
        });
    }
  }

  function canClip(el: Element, style: CSSStyleDeclaration) {
    return (
      el.clientWidth &&
      el.clientHeight &&
      style.visibility === "visible" &&
      style.textOverflow !== "ellipsis" &&
      style.webkitLineClamp === "none" &&
      el.textContent?.trim() &&
      !el.closest('[aria-hidden="true"]')
    );
  }

  function uniformRows() {
    const rows = [...document.querySelectorAll('tbody > tr, [role="row"]')].filter(
      (row) =>
        row.querySelector(':scope > :is(td,[role="cell"],[role="gridcell"])') &&
        !row.querySelector('th,[role="columnheader"]') &&
        row.getClientRects().length,
    );

    if (rows.length < 2 || rows.some((row) => row.parentElement !== rows[0]!.parentElement)) return;

    const heights = new Set(rows.map((row) => Math.round(row.getBoundingClientRect().height)));

    if (heights.size === 1) return heights.values().next().value;
  }
}

export function sourceFindings(source: string, tokens: string): Finding[] {
  const findings: Finding[] = [];
  const styles = [
    ...source.matchAll(
      /<style\b[^<>]*>([^<]*)<\/style>|(?:style|class)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
    ),
  ]
    .map((m) => m[1] ?? m[2] ?? m[3])
    .join("\n")
    .replace(/\/\*[\s\S]*?(?:\*\/|$)/g, "");
  const defined = new Set(
    Array.from((tokens + "\n" + styles).matchAll(/(--[\w-]+)\s*:/g), (m) => m[1]),
  );
  const references = new Set(Array.from(styles.matchAll(/var\(\s*(--[\w-]+)\s*\)/g), (m) => m[1]!));

  for (const name of references) {
    if (findings.length >= 100) break;

    if (!defined.has(name))
      findings.push({
        rule: "token",
        severity: "error",
        target: name,
        expected: "defined",
        actual: "unknown",
        detail: `Unknown token ${name}.`,
      });
  }

  if (tokens.includes("--color-")) {
    const color = styles.match(
      /(?:color|background|border(?:-color)?|fill|stroke)\s*:\s*(#[\da-f]{3,8})\b|-\[(#[\da-f]{3,8})\]/i,
    );

    if (color) {
      const value = color[1] ?? color[2]!;

      findings.push({
        rule: "rawColor",
        severity: "advice",
        target: "color",
        expected: "color token",
        actual: value,
        detail: `Raw color ${value}. Consider a color token.`,
      });
    }
  }

  const scripts = source.match(/<script\b|\son[\w-]+\s*=|javascript\s*:/gi);

  if (scripts)
    findings.push({
      rule: "script",
      severity: "error",
      target: "authored scripts or handlers",
      expected: 0,
      actual: scripts.length,
      detail: "Authored scripts and handlers are disabled during visual checks.",
    });

  return findings;
}

type Preferences = { preferences: { rule: { key: string; value: string | number } }[] };
export type RuleContext = { memory?: Preferences; messages: { body: string }[] };

const rowHeightOverrides = [
  /\b\d+\s*px(?:[ -]tall)?\s+rows?\b/i,
  /\brows?\s+(?:at\s+)?\d+\s*px\s+(?:tall|high)\b/i,
  /\brow[ -]height\s*(?:(?:of|to|is)\s*|[:=]\s*)?\d+/i,
  /\b(?:change|override|increase|reduce|decrease)\s+(?:the\s+)?row[ -](?:height|density)\b/i,
  /\b(?:taller|shorter)\s+rows?\b|\brows?\s+(?:taller|shorter)\b/i,
  /\b(?:roomier|spacious|dense|denser|compact|tighter)\s+(?:rows?|table|density)\b/i,
  /\b(?:rows?|table)\s+(?:more\s+)?(?:roomier|spacious|dense|denser|compact|tighter)\b/i,
];

export function rowHeightFindings(context: RuleContext, actual?: number): Finding[] {
  const rules = context.memory?.preferences.filter((p) => p.rule.key === "rowHeight");
  const expected = rules?.length === 1 ? rules[0]!.rule.value : undefined;

  if (!actual || typeof expected !== "number" || Math.abs(actual - expected) <= 1) return [];

  const request = context.messages.at(-1)?.body ?? "";

  if (rowHeightOverrides.some((pattern) => pattern.test(request))) return [];

  return [
    {
      rule: "rowHeight",
      severity: "advice",
      target: "table rows",
      actual,
      expected,
      detail: `Rows measure ${actual}px. The saved row height is ${expected}px.`,
    },
  ];
}

export function regressions(before: Finding[], after: Finding[]): Finding[] {
  const remaining = [...before];
  const excess = ({ actual, expected }: Finding) =>
    typeof actual === "number" && typeof expected === "number" ? Math.abs(actual - expected) : 0;

  return after.filter((finding) => {
    const index = remaining.findIndex(
      (previous) =>
        previous.rule === finding.rule &&
        previous.target === finding.target &&
        ((previous.actual === finding.actual && previous.expected === finding.expected) ||
          (excess(previous) > 0 && excess(previous) >= excess(finding))),
    );

    if (index < 0) return true;

    remaining.splice(index, 1);

    return false;
  });
}
