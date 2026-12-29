import { approvalState, type Approval } from "../shared/approvals";
import { densityFor, topic, type SourceLink, type Suggestion } from "../shared/design-dna";
import { foundations } from "../shared/design-system";
import type { DesignRule } from "../shared/memory";
import {
  componentTag,
  type CanvasNode,
  type DesignSystem,
  type LibraryInfo,
} from "../shared/types";
import type { Target } from "../shared/agent";

type Sample = Target & { name: string; pageId: string; source: string };
type Review = {
  design: DesignSystem;
  designRevision: number;
  library: LibraryInfo | null;
  definitions: (Sample & Pick<CanvasNode, "kind">)[];
  approvals: Approval[];
  targets: Target[];
  frame: (id: string) => CanvasNode | undefined;
  excerpt: (id: string) => string;
  approval: (id: string) => Approval | undefined;
};

export function designSuggestions(review: Review): Suggestion[] {
  const sources = sampleFrames(review);
  const suggestions = new Map<string, Suggestion>();
  const components = new Set(review.design.components.slice(0, 256).map((c) => c.tag));

  for (const suggestion of [
    ...definitions(review),
    ...patterns(sources.approved, "approved", components),
    ...patterns(sources.scope, "scope", components),
  ]) {
    const key = topic(suggestion.rule);

    if (!suggestions.has(key)) suggestions.set(key, suggestion);
  }

  return [...suggestions.values()];
}

function sampleFrames({ approvals, targets, frame, excerpt, approval }: Review) {
  const approved: Sample[] = [];
  const scope: Sample[] = [];
  const recent = approvals.slice(-24).reverse();
  const candidates = new Set([...recent.map((a) => a.nodeId), ...targets.map((t) => t.id)]);

  for (const id of candidates) {
    const node = frame(id);

    if (node?.kind !== "frame") continue;

    const state = approvalState(node, recent.find((a) => a.nodeId === id) ?? approval(id));

    if (state === "changed") continue;

    const group = state === "approved" ? approved : scope;

    if (group.length === 8) continue;

    group.push({ id, name: node.name, rev: node.rev, pageId: node.pageId, source: excerpt(id) });
  }

  return { approved, scope };
}

function link(node: Sample): SourceLink {
  return { name: node.name + " v" + node.rev, nodeId: node.id, pageId: node.pageId };
}

const slots = [
  ["primaryColor", ["--color-primary", "--color-brand", "--color-accent"]],
  ["bodyFont", ["--font-body", "--font-sans"]],
  ["headingFont", ["--font-heading", "--font-display"]],
  ["spacing", ["--spacing", "--spacing-md", "--spacing-base"]],
  ["radius", ["--radius", "--radius-md", "--radius-base"]],
] as const;

function definitions({ design, designRevision, library, definitions }: Review): Suggestion[] {
  const evidence = { kind: "system", revision: designRevision } as const;
  const suggestions: Suggestion[] = [];
  const css = design.tokens;
  const local = definitions.slice(-256);
  const vars = css.length <= 64000 ? foundations(css, css, [""]).vars[""] : {};

  function links(node?: Sample): SourceLink[] {
    if (node) return [link(node)];

    if (library && local.length === definitions.length)
      return [
        {
          name: library.name,
          fileId: library.fileId,
          pageId: library.catalog?.pageId ?? undefined,
        },
      ];

    return [{ name: "File definitions" }];
  }

  for (const [key, names] of slots) {
    const value = names.find((name) => vars[name]);

    if (!value) continue;

    const declaration = new RegExp(value + "\\s*:");
    const sheet = local.findLast((n) => n.kind === "tokens" && declaration.test(n.source));
    const raw = vars[value];
    const alias = /^var\((--[\w-]+)\)$/.exec(raw);
    const sample = (alias ? (vars[alias[1]] ?? raw) : raw).slice(0, 100);

    suggestions.push({
      rule: { key, value },
      sample,
      evidence,
      reason: "Declared token · default theme",
      links: links(sheet),
    });
  }

  const tag = design.components
    .slice(0, 256)
    .find((c) => /^x-(button-primary|primary-button|primary-action)$/.test(c.tag))?.tag;

  if (tag) {
    const component = local.find((n) => n.kind === "component" && componentTag(n.name) === tag);

    suggestions.push({
      rule: { key: "primaryAction", value: tag },
      evidence,
      reason: "Named primary component",
      links: links(component),
    });
  }

  return suggestions;
}

type FrameKind = "approved" | "scope";

function patterns(frames: Sample[], kind: FrameKind, components: Set<string>): Suggestion[] {
  const votes = new Map<string, { rule: DesignRule; frames: Sample[] }>();

  for (const frame of frames) {
    for (const rule of observations(frame.source, components)) {
      const key = JSON.stringify(rule);
      const vote = votes.get(key) ?? { rule, frames: [] };

      vote.frames.push(frame);
      votes.set(key, vote);
    }
  }

  const minimum = kind === "scope" ? 2 : 1;

  return [...votes.values()].flatMap(({ rule, frames: matches }) => {
    if (matches.length < minimum || matches.length <= frames.length / 2) return [];

    const count = matches.length + " of " + frames.length;

    return [
      {
        rule,
        reason:
          count + (kind === "approved" ? " approved frames" : " frames in scope") + " · source",
        links: matches.map(link),
        evidence: { kind, frames: matches.map(({ id, rev }) => ({ id, rev })) },
      },
    ];
  });
}

function observations(source: string, components: Set<string>): DesignRule[] {
  const html = source.replace(
    /<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>|\/\*[\s\S]*?\*\//gi,
    "",
  );
  const rules = styleRules(html);

  if (/<table\b|role=["'](?:table|grid)["']/i.test(html))
    rules.push({ key: "layout", value: "table" });
  else if (/<aside\b/i.test(html) && /<main\b/i.test(html))
    rules.push({ key: "layout", value: "split" });
  else if (/\bdisplay:\s*grid\b|class=["'][^"']*\bgrid-cols-/i.test(html))
    rules.push({ key: "layout", value: "grid" });

  const button = /<(x-(?:[\w-]+-)?button(?:-primary)?)(?=[\s/>])/i.exec(html)?.[1].toLowerCase();

  if (button && components.has(button)) rules.push({ key: "primaryAction", value: button });

  return rules;
}

function styleRules(html: string): DesignRule[] {
  const rules: DesignRule[] = [];
  const styles = [
    ...html.matchAll(/\bstyle\s*=\s*["']([^"']*)["']|<style\b[^>]*>([^<]*)<\/style>/gi),
  ]
    .map((m) => m[1] || m[2])
    .join(";");
  const row =
    /<(?:tr\b|li\b|[^>]{1,120}\brole=["']row["'])[^>]{0,500}(?<![-\w])height\s*:\s*(\d{1,3})px/i.exec(
      html,
    );

  if (row && Number(row[1]) > 0) {
    const value = Number(row[1]);

    rules.push({ key: "rowHeight", value }, densityFor(value));
  }

  for (const [property, key] of [
    ["gap", "gap"],
    ["font-size", "textSize"],
    ["border-radius", "cornerRadius"],
  ] as const) {
    const values = [
      ...styles.matchAll(
        new RegExp("(?:^|[;{])\\s*" + property + "\\s*:\\s*(\\d{1,3})px(?=\\s*(?:[;}]|$))", "gi"),
      ),
    ].map((m) => Number(m[1]));

    if (values[0] && values.every((v) => v === values[0])) rules.push({ key, value: values[0] });
  }

  const color = /\bbackground(?:-color)?\s*:\s*(#[\da-f]{6})\b/i.exec(styles)?.[1];

  if (color && new Set(color.toLowerCase().match(/[\da-f]{2}/g)).size > 1)
    rules.push({ key: "accentColor", value: color.toLowerCase() });

  return rules;
}
