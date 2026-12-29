import type { ClientContext, SessionConfigOption } from "@agentclientprotocol/sdk";
import type { AgentOptions, AgentSettings, Provider } from "../../shared/agent";
import { agentChoice } from "../../shared/chat-schema";

export type Options = SessionConfigOption[] | null | undefined;

export class ChoiceError extends Error {
  constructor() {
    super(
      "This model or effort is unavailable. Open Model & effort to choose again or use Default.",
    );
  }
}

function option(options: Options, id: string) {
  const match = options?.find((item) => item.id === id);
  const category = id === "model" ? "model" : "thought_level";

  if (!match || match.type !== "select" || (match.category && match.category !== category)) return;

  const values = match.options
    .flatMap((entry) => ("group" in entry ? entry.options : [entry]))
    .filter(({ value }) => agentChoice.safeParse(value).success)
    .map(({ value, name }) => ({ value, name: name.slice(0, 100) }));

  return { values, current: match.currentValue };
}

function effortId(provider: Provider) {
  return provider === "codex" ? "reasoning_effort" : "effort";
}

export function choices(options: Options, provider: Provider): AgentOptions {
  return {
    models: option(options, "model")?.values ?? [],
    efforts: option(options, effortId(provider))?.values ?? [],
  };
}

export function currentSettings(options: Options, provider: Provider): AgentSettings {
  return {
    model: option(options, "model")?.current,
    effort: option(options, effortId(provider))?.current,
  };
}

export async function configure(
  agent: ClientContext,
  sessionId: string,
  provider: Provider,
  initial: Options,
  settings: AgentSettings,
): Promise<Options> {
  let options = initial;
  const keys = [
    ["model", settings.model],
    [effortId(provider), settings.effort],
  ] as const;

  for (const [configId, value] of keys) {
    if (!value) continue;

    const field = option(options, configId);

    if (!field?.values.some((item) => item.value === value)) throw new ChoiceError();

    if (field.current === value) continue;

    try {
      options = (await agent.request("session/set_config_option", { sessionId, configId, value }))
        .configOptions;
    } catch {
      throw new ChoiceError();
    }
  }

  for (const [id, value] of keys) {
    if (value && option(options, id)?.current !== value) throw new ChoiceError();
  }

  return options;
}
