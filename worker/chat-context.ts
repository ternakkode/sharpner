import {
  hasSource,
  maxContextChars,
  type DesignSource,
  type SelectionContext,
  type Target,
} from "../shared/agent";
import { approvalState, type Approval } from "../shared/approvals";
import { scopeDesign } from "../shared/component-scope";
import {
  effectivePreferences,
  type ApprovedExample,
  type CatalogEntry,
  type MemorySnapshot,
} from "../shared/memory";
import {
  componentTag,
  type Brand,
  type CanvasNode,
  type ComponentDef,
  type DesignSystem,
  type LibraryInfo,
  type Page,
} from "../shared/types";

export type ChatInput = Pick<SelectionContext, "messages" | "pin"> & {
  pageId: string;
  targets: Target[];
  review?: boolean;
};

type SourceNode = CanvasNode & { source: string };

type FileContext = {
  pages: Page[];
  nodes: CanvasNode[];
  node: (id: string) => SourceNode | null;
  approvals: Approval[];
  design: DesignSystem;
  library: LibraryInfo | null;
  brand: Brand;
  memory: MemorySnapshot;
};

export function chatContext(file: FileContext, input: ChatInput): SelectionContext {
  const page = file.pages.find((p) => p.id === input.pageId);

  if (!page) throw new Error("This page is no longer available.");

  const nodes = input.targets.map((target) => editable(file, page, target));
  const { library, memory, design } = file;

  const preferences = effectivePreferences(memory, page.id).map(
    ({ evidence: _evidence, ...rule }) => rule,
  );
  const required = scopeDesign(nodes.map((n) => n.source).join("\n"), design);

  const context: SelectionContext = {
    page: page.name,
    nodes,
    messages: input.messages,
    pin: input.pin,
    contextRevision: memory.revision,
    design: { tokens: design.tokens, components: [...required.components] },
    memory: {
      preferences,
      brand: file.brand,
      library: library && { name: library.name, brand: library.catalog?.brand },
      catalog: [],
      omitted: design.components.length,
      examples: [],
    },
  };
  const keywords = words(
    [
      page.name,
      page.description,
      input.messages.at(-1)?.body,
      ...nodes.map((n) => n.name),
      ...preferences.map((p) => p.rule.value),
    ].join(" "),
  );
  const examples = approvedExamples(file, page, nodes, keywords);
  const catalog = rankComponents(file, context, keywords, examples);

  addDiscovery(context, design, catalog, examples);

  return context;
}

function editable(file: FileContext, page: Page, { id, rev }: Target): DesignSource {
  const node = file.node(id);

  if (!node || node.rev !== rev || node.pageId !== page.id)
    throw new Error("The selection changed. Try again with the current design.");

  if (!hasSource(node.kind)) throw new Error("Select frames, components or token sheets.");

  const { name, kind, width, height, source } = node;

  return { id, rev, name, kind, width, height, source };
}

function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .match(/[\p{L}\p{N}]{3,}/gu)
      ?.map((word) => word.replace(/s$/, "")),
  );
}

function matches(text: string, keywords: Set<string>): string[] {
  return [...words(text)].filter((word) => keywords.has(word));
}

function approvedExamples(
  file: FileContext,
  page: Page,
  targets: DesignSource[],
  keywords: Set<string>,
): ApprovedExample[] {
  const approved = new Map(file.approvals.map((a) => [a.nodeId, a]));
  const pages = new Map(file.pages.map((p) => [p.id, p.name]));

  const candidates = file.nodes.flatMap((node) => {
    const approval = approved.get(node.id);

    if (
      node.kind !== "frame" ||
      !approval ||
      approvalState(node, approval) !== "approved" ||
      targets.some((n) => n.id === node.id)
    )
      return [];

    const name = pages.get(node.pageId)!;
    const common = matches(node.name + " " + name, keywords);
    const sameWidth = targets.some((n) => n.width === node.width);
    const samePage = page.id === node.pageId;

    const reasons = [
      samePage && "same page",
      sameWidth && "same width",
      ...common.slice(0, 3),
    ].filter(Boolean);
    const score = common.length * 3 + Number(sameWidth) * 2 + Number(samePage);

    return [
      {
        node,
        name,
        score,
        approvedAt: approval.approvedAt,
        reason: reasons.join(", ") || "recent approval",
      },
    ];
  });

  return candidates
    .sort((a, b) => b.score - a.score || b.approvedAt - a.approvedAt)
    .slice(0, 2)
    .map(({ node, name, approvedAt, reason }) => {
      const { id, rev, width } = node;
      const source = file.node(id)!.source;

      return {
        id,
        rev,
        width,
        name: node.name,
        page: name,
        approvedAt,
        reason,
        source: source.slice(0, 6000),
        truncated: source.length > 6000,
      };
    });
}

type Ranked = { entry: CatalogEntry; score: number };

function rankComponents(
  file: FileContext,
  context: SelectionContext,
  keywords: Set<string>,
  examples: ApprovedExample[],
): Ranked[] {
  const components = [...(file.library?.catalog?.primitives ?? []), ...file.nodes].filter(
    (n) => n.kind === "component",
  );
  const notes = new Map(components.map((n) => [componentTag(n.name), n.description]));
  const used = new Set(
    examples.flatMap((e) => e.source.toLowerCase().match(/<x-[a-z0-9-]+/g) ?? []),
  );

  const action = context.memory.preferences.find((p) => p.rule.key === "primaryAction");

  return file.design.components
    .map(({ tag, html }) => {
      const usage = notes.get(tag)?.slice(0, 150);
      const props = new Set<string>();

      for (const match of html.matchAll(/\{\{\s*([\w-]+)/g)) {
        props.add(match[1]!.slice(0, 64));

        if (props.size === 12) break;
      }

      const score =
        (action?.rule.value === tag ? 100 : 0) +
        3 * matches(tag, keywords).length +
        matches(usage ?? "", keywords).length +
        Number(used.has("<" + tag));
      const entry = {
        tag,
        usage,
        props: props.size ? [...props] : undefined,
        slot: /<slot[\s>/]/i.test(html) || undefined,
      };

      return { entry, score };
    })
    .sort((a, b) => b.score - a.score);
}

function addDiscovery(
  context: SelectionContext,
  design: DesignSystem,
  ranked: Ranked[],
  examples: ApprovedExample[],
): void {
  const { memory } = context;
  let remaining = maxContextChars - JSON.stringify(context).length;
  let catalogBudget = Math.min(20_000, Math.floor(remaining / 3));

  const suggested: string[] = [];

  for (const { entry, score } of ranked) {
    const size = JSON.stringify(entry).length + 1;

    if (size > catalogBudget) continue;

    memory.catalog.push(entry);

    if (score || !context.nodes.length) suggested.push(entry.tag);

    memory.omitted--;
    catalogBudget -= size;
    remaining -= size;
  }

  const included = new Set<ComponentDef>(context.design.components);
  let definitionBudget = Math.min(48_000, remaining);

  for (const tag of suggested.slice(0, 12)) {
    const dependencies = scopeDesign("<" + tag + ">", design).components.filter(
      (c) => !included.has(c),
    );

    const size = dependencies.reduce((total, c) => total + JSON.stringify(c).length + 1, 0);

    if (size > definitionBudget) continue;

    for (const component of dependencies) included.add(component);

    remaining -= size;
    definitionBudget -= size;
  }

  context.design.components = design.components.filter((c) => included.has(c));

  for (const example of examples) {
    const size = JSON.stringify(example).length + 1;

    if (size > remaining) continue;

    memory.examples.push(example);
    remaining -= size;
  }
}
