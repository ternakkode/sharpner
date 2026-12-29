import { reviewWidths, type WidthCheck } from "../shared/frame-review";
import { ruleLabels } from "../shared/memory";
import { notesText } from "../shared/notes-text";
import type { NotesSnapshot } from "../worker/implementation-notes";
import type { Room } from "./room";

type Frame = NotesSnapshot["frames"][number] & { checks: ReturnType<typeof widthResult>[] };
export type Notes = Omit<NotesSnapshot, "frames"> & { frames: Frame[] };

export function prepareNotes(snapshot: NotesSnapshot, reviews: Room["reviews"]): Notes {
  const frames = snapshot.frames.map((frame) => {
    const known = reviews.get(frame.id);

    const checks = Object.values(reviewWidths).map((width) => {
      const result =
        known?.rev === frame.rev ? known.checks.find((c) => c.width === width) : undefined;

      return widthResult(width, result);
    });

    return { ...frame, checks };
  });

  return { ...snapshot, frames };
}

function widthResult(width: number, check?: WidthCheck) {
  const findings =
    check?.findings.map(({ detail, severity }) => ({ severity, detail: notesText(detail) })) ?? [];

  return {
    width,
    findings,
    result:
      !check || check.unavailable
        ? "Untested"
        : findings.length
          ? "Findings"
          : "No issues detected",
    reason: check?.unavailable ? notesText(check.unavailable) : undefined,
  };
}

export function markdown(notes: Notes): string {
  const { file, frames, flow, pages, components, tokens } = notes;
  const names = new Map(frames.map((f) => [f.id, f.name]));
  const lines = [
    "# Implementation notes",
    "",
    `${inline(file.name)} · File ${inline(file.id)} · Context revision ${notes.contextRevision} · Design system revision ${notes.designRevision}`,
    "",
    "## Behavior",
    "",
  ];

  if (flow) {
    lines.push(
      `${inline(flow.name)} · Revision ${flow.revision} · Start at ${inline(names.get(flow.start.id)!)}`,
      "",
    );

    for (const { from, label, to } of flow.transitions)
      lines.push(
        `- ${inline(names.get(from.id)!)} → ${inline(label)} → ${inline(names.get(to.id)!)}`,
      );
  } else lines.push("No flow selected.");

  lines.push(
    "",
    `Keyboard behavior — ${notes.keyboard}`,
    "",
    notes.checkScope,
    "",
    "## Open questions",
    "",
    ...notes.questions,
  );

  for (const page of pages) {
    lines.push(...pageLines(page));

    for (const frame of frames.filter((f) => f.pageId === page.id))
      lines.push(...frameLines(frame));
  }

  lines.push("", "## Components", "");

  if (!components.length) lines.push("No components referenced.");

  for (const { tag, html, rev, usage } of components) {
    lines.push(`### ${inline(tag)}${rev ? " · Revision " + rev : ""}`, "");

    if (usage) lines.push(inline(usage), "");

    lines.push(block(html, "html"), "");
  }

  lines.push("", "## Tokens", "", tokens ? block(tokens, "css") : "No token CSS.", "");

  return lines.join("\n");
}

function pageLines(page: Notes["pages"][number]) {
  const lines: string[] = [];

  lines.push("", `## Page rules and rationale for ${inline(page.name)}`, "");

  if (page.description) lines.push(inline(page.description), "");

  if (!page.rules.length) lines.push("No saved rules apply.");

  for (const rule of page.rules) {
    const source = rule.source
      ? `, from ${inline(rule.source.name)} revision ${rule.source.revision}`
      : "";

    lines.push(
      `- ${ruleLabels[rule.key]} — ${inline(String(rule.value))} (${rule.scope}, ${rule.origin}${source})${rule.reason ? " — " + inline(rule.reason) : ""}`,
    );
  }

  return lines;
}

function frameLines(frame: Frame) {
  const { name, id, rev, viewport, section, states, checks, questions } = frame;
  const lines = [
    "",
    `### ${inline(name)} · Revision ${rev}`,
    "",
    `Frame ${inline(id)} · ${viewport.width} × ${viewport.height ?? "auto"} px`,
    "",
    `Approved ${new Date(frame.approvedAt).toISOString()} · **${frame.changedSinceApproval ? "Changed since approval" : "Unchanged since approval"}**`,
  ];

  if (section)
    lines.push("", inline(section.name), section.description ? inline(section.description) : "");

  lines.push("", "#### Linked states", "");

  if (!states.length) lines.push("No linked states.");

  for (const state of states)
    lines.push(
      `- ${inline(state.state)} — ${inline(state.name ?? state.frameId)} from ${inline(state.originalId)} revision ${state.originalRev}${state.stale ? " (stale)" : ""}`,
    );

  lines.push(...widthLines(checks));

  if (questions.length)
    lines.push("", "#### Open questions", "", ...questions.map((q) => "- " + q));

  lines.push("", block(frame.html, "html"));

  return lines;
}

function widthLines(checks: Frame["checks"]) {
  const lines: string[] = [];

  lines.push("", "#### Width checks", "");

  for (const check of checks) {
    lines.push(
      `- ${check.width} px — ${check.result}${check.reason ? " — " + inline(check.reason) : ""}`,
    );

    for (const finding of check.findings)
      lines.push(`  - ${finding.severity} — ${inline(finding.detail)}`);
  }

  return lines;
}

function fence(text: string, minimum: number) {
  let length = minimum;

  for (const run of text.matchAll(/`+/g)) length = Math.max(length, run[0].length + 1);

  return "`".repeat(length);
}

function inline(text: string) {
  const marker = fence(text, 1);

  return marker + " " + text.replace(/[\r\n]/g, " ") + " " + marker;
}

function block(text: string, language: string) {
  const marker = fence(text, 3);

  return marker + language + "\n" + text + "\n" + marker;
}
