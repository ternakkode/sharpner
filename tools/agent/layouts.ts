import { z } from "zod";
import { layoutTurn, newFrame } from "../../shared/chat-schema";
import type { Exploration, LayoutPreview } from "../../shared/layout-exploration";
import { layouts } from "../../shared/memory";
import type { AgentBinding, DesignSource } from "../../shared/agent";
import { withAgent } from "./acp";
import { findingsFor, type CheckContext } from "./check-edits";
import { designContext, designRules, type readEdits } from "./edits";
import { renderDrafts, type Inspection } from "./render-draft";
import { regressions } from "./visual-findings";

const settlement = z.object({ fileId: z.uuid(), id: z.uuid() }).strict();

export const layoutRequest = z.discriminatedUnion("action", [
  layoutTurn.extend({
    action: z.literal("explore"),
    targets: z.array(layoutTurn.shape.targets.element.strict()).max(1),
  }),
  settlement.extend({ action: z.literal("choose"), index: z.int().min(0).max(2) }),
  settlement.extend({ action: z.literal("cancel") }),
]);

type Request = z.infer<typeof layoutTurn>;
type Answer = ReturnType<typeof readEdits>;
type Pending = {
  request: Request;
  binding?: AgentBinding;
  notice?: string;
  contextRevision: number;
  references: CheckContext["references"];
  answers: Answer[];
  expiresAt: number;
  timer: NodeJS.Timeout;
};

export class LayoutDrafts {
  private drafts = new Map<string, Pending>();

  async explore(
    request: Request,
    input: CheckContext & { binding?: AgentBinding },
    signal: AbortSignal,
  ): Promise<Exploration> {
    const { renderComponents, binding, ...context } = input;
    const target = context.nodes[0];

    if (target && target.kind !== "frame") throw new Error("Select a single frame to explore.");

    if (!renderComponents) throw new Error("The component library is too large to preview.");

    const session = await withAgent({ ...request, binding }, signal, (ask) =>
      ask(layoutPrompt(context), context.references),
    );
    const { text, imagesSkipped } = session.result;
    const { frame, options } = readOptions(text, target);
    const checked = await previews(input, renderComponents, frame, options, signal);

    signal.throwIfAborted();

    if (this.drafts.size >= 8) throw new Error("Too many open previews. Close one and try again.");

    const id = crypto.randomUUID();
    const ttl = 10 * 60_000;
    const expiresAt = Date.now() + ttl;
    const timer = setTimeout(() => this.drafts.delete(id), ttl).unref();

    this.drafts.set(id, {
      request,
      binding: session.binding,
      notice: session.notice,
      contextRevision: context.contextRevision,
      references: context.references,
      answers: checked.map((item) => item.answer),
      expiresAt,
      timer,
    });

    return {
      id,
      expiresAt,
      imagesSkipped,
      name: frame.name,
      width: frame.width,
      options: checked.map((item) => item.preview),
    };
  }

  choose(fileId: string, id: string, index: number) {
    const saved = this.take(fileId, id);
    const answer = saved.answers[index];

    if (!answer) throw new Error("Choose an available layout.");

    return {
      request: saved.request,
      checked(context: CheckContext) {
        if (
          context.contextRevision !== saved.contextRevision ||
          JSON.stringify(context.references) !== JSON.stringify(saved.references)
        )
          throw new Error("The file or its references changed. Explore again.");

        return { answer, binding: saved.binding, notice: saved.notice };
      },
    };
  }

  take(fileId: string, id: string): Pending {
    const draft = this.drafts.get(id);

    if (!draft || draft.request.fileId !== fileId || draft.expiresAt <= Date.now())
      throw new Error("These layouts are no longer available. Explore again.");

    clearTimeout(draft.timer);
    this.drafts.delete(id);

    return draft;
  }
}

const option = z
  .object({
    layout: z.enum(layouts),
    tradeoff: z.string().trim().min(1).max(500),
    source: newFrame.shape.source,
  })
  .strict();

const options = z.array(option).min(2).max(3);
const existing = z.object({ options }).strict();
const creation = existing.extend({ frame: newFrame.omit({ source: true }).strict() });

type Frame = Pick<DesignSource, "name" | "width" | "height">;
type Choice = z.infer<typeof option>;
type Candidates = { frame: Frame; options: Choice[] };

function layoutPrompt(context: Omit<CheckContext, "renderComponents">): string {
  const frame = context.nodes.length ? "" : '"frame":{"name":"Issues","width":1200,"height":null},';

  return `Explore layouts for one frame in Sharpner Chat. Follow the last member message.
${designRules}
${frame ? "Create one new frame. Pick a shared name and viewport. Use null for auto height." : "Redesign node 0 in place. Keep its content, controls, name and viewport. Omit frame."}
Provide two or three genuinely different structures. Use a different layout from ${layouts.join(", ")} for each.
Reorganize the hierarchy, grouping or navigation. Color and spacing changes alone do not count.
Use the same data, exact visible words, controls, constraints, tokens and selected references for every option.
For each, give one concrete benefit and one cost in the member's language. Supply complete HTML for each option.
Return only JSON in this shape with two or three options: {${frame}"options":[{"layout":"split","tradeoff":"…","source":"<main>…</main>"}]}.
${designContext(context)}`;
}

function readOptions(text: string, target?: DesignSource): Candidates {
  try {
    const data = JSON.parse(text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1"));

    if (target) return { frame: target, ...existing.parse(data) };

    const parsed = creation.parse(data);

    return { ...parsed, frame: { ...parsed.frame, height: parsed.frame.height ?? null } };
  } catch {
    throw new Error(
      "The agent didn’t return two or three usable layouts. Try a more specific request.",
    );
  }
}

type CheckedOption = { answer: Answer; preview: LayoutPreview };

async function previews(
  input: CheckContext,
  components: NonNullable<CheckContext["renderComponents"]>,
  frame: Frame,
  choices: Choice[],
  signal: AbortSignal,
): Promise<CheckedOption[]> {
  const target = input.nodes[0];
  const design = { tokens: input.design.tokens, components };

  const drafts = choices.map(({ source }) => ({
    html: source,
    width: frame.width,
    height: frame.height,
    design,
    compareLayouts: true,
    screenshot: true,
  }));

  if (target) drafts.push({ ...drafts[0]!, html: target.source, screenshot: false });

  const results = await renderDrafts(drafts, signal);
  const baseline = target && results[choices.length]!;
  const previous = baseline ? findingsFor(input, baseline, target, design) : [];

  validateAlternatives(choices, results, target);

  return choices.map(({ layout, tradeoff, source }, i) => {
    const result = results[i]!;

    const item = { ...frame, kind: "frame" as const, source };
    const findings = regressions(previous, findingsFor(input, result, item, design));
    const problem = findings.find((finding) => finding.severity === "error");

    if (problem) throw new Error(`The ${layout} layout failed visual checks. ${problem.detail}`);

    const advice = findings
      .map((f) => f.detail)
      .join(" ")
      .slice(0, 850);
    const summary =
      `Applied the ${layout} layout. ${tradeoff}\n\nChecked offline. ${advice}`.trim();
    const answer: Answer = target
      ? { summary, changes: [{ id: target.id, rev: target.rev, source }], frames: [] }
      : { summary, changes: [], frames: [{ ...frame, source }] };

    return { answer, preview: { layout, tradeoff, screenshot: result.screenshot!, advice } };
  });
}

function validateAlternatives(
  choices: Choice[],
  results: Inspection[],
  target?: DesignSource,
): void {
  const structures = new Set<string>();
  const screenshots = new Set<string>();
  const names = new Set<string>();
  const words = new Set<string>();

  for (const result of results) {
    if (result.unavailable) throw new Error(result.unavailable);

    words.add(result.text.split(/\s+/).sort().join(" "));
  }

  if (words.size !== 1)
    throw new Error("The layouts changed the visible content. Try again with the same data.");

  for (const [i, choice] of choices.entries()) {
    const { structure, screenshot } = results[i]!;

    if (!screenshot || !structure) throw new Error("Preview unavailable. Try a smaller frame.");

    if (
      choice.source === target?.source ||
      structures.has(structure) ||
      screenshots.has(screenshot) ||
      names.has(choice.layout)
    )
      throw new Error("The layouts are too similar. Ask for different structures.");

    structures.add(structure);
    screenshots.add(screenshot);
    names.add(choice.layout);
  }
}
