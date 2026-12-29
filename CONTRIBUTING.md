# Contributing to Sharpner

Small, readable changes are welcome. For a bug, include steps to reproduce it.
This fork differs from [the original](https://github.com/Royal-lobster/sharpner) in
having no sign-in and supporting local Chat. Send a change that has nothing to do with that to the original, and
keep changes here small so that its updates still merge.

## Prerequisites

- Node.js 24 or newer and pnpm 11.17.0 (`packageManager` pins the version).
- No Cloudflare account: local D1, R2, and Durable Objects are emulated.

## Run locally

```sh
pnpm install --frozen-lockfile
cp wrangler.example.jsonc wrangler.jsonc
pnpm db:migrate
pnpm dev
```

`pnpm dev` reloads changed code; `pnpm start` serves a build, as in the
[README](README.md#run-it). Both listen on `127.0.0.1:5199` and use the same designs in
`.wrangler/state`, so back them up before you work on migrations.

Vite serves the app and Worker together. The example database ID works for local
emulation; replace it with your own D1 database ID before deploying. The real
`wrangler.jsonc` is ignored, so account configuration stays local.

Browser Rendering downloads a headless browser on first use. To run without it,
remove the `browser` binding from your local `wrangler.jsonc`; screenshots and
thumbnail generation will be unavailable.

## Verify changes

```sh
[ -f wrangler.jsonc ] || cp wrangler.example.jsonc wrangler.jsonc
pnpm test
pnpm typecheck
pnpm build
```

Type checking needs a `wrangler.jsonc`. In a new worktree, copy the example file;
never copy a deployer's `wrangler.jsonc`, which targets production.

Tests run in Node and use at most four workers. Type checking regenerates ignored
Worker resource types; `worker/env.d.ts` declares the secrets and optional browser
binding without requiring local credentials. CI runs these same checks from
the example configuration; it does not need a Cloudflare token.

`pnpm test:stress` runs the optional canvas-layout stress suite with one worker.
It covers 50,000-node pages, edit bursts, nested sections, 10,000 comments, repeated
page visits and reconnect snapshots. The normal test suite skips these larger
workloads and keeps the cache-invalidation regression tests.

For UI changes, also check the actual app at desktop and narrow mobile widths,
keyboard navigation, focus restoration, and reduced-motion settings. Capture
interaction changes in a short video when useful. Keep verification media outside
the checkout and attach it to the pull request; do not commit recordings or test
screenshots. Agents and people can launch an isolated, production-free instance
and drive it in a browser and over MCP with the
[`verify-sharpner` skill](.agents/skills/verify-sharpner/SKILL.md).

For startup changes, measure direct file opens and cached refreshes through a
visible, fully revealed canvas preview, as well as the workspace file grid. Include
normal motion, a file with multiple frames using preview batches, and production
cache headers. A successful metadata response or an error page does not verify canvas loading.

## Code conventions

- Follow the vocabulary in [CONTEXT.md](CONTEXT.md).
- Keep a module's responsibilities together and its caller-facing interface small.
  Prefer direct code over a helper that only renames an expression. Name the
  domain decision when extracting complex logic.
- Keep shared layout in `shared/layout.ts`, so the browser, agent tools, and
  screenshots agree. Auto-height changes must reflow surrounding sections.
- Preserve revision checks, source-cache budgets, request backpressure, and the
  first-camera-fit guard when changing the realtime client or renderer.
- Keep `worker/guard.ts` in front of every Worker route. It is the only protection.
- Use [shadcn/ui's component catalog](https://ui.shadcn.com/docs/components)
  before adding custom app controls. Generated primitives live in
  `src/components/ui`; add missing ones with
  `pnpm dlx shadcn@latest add <component>`.
- The interface uses [Mira preset `b1D6KRrU`](https://ui.shadcn.com/create?preset=b1D6KRrU)
  with Sharpner's amber primary and logo. Theme roles are in `src/styles.css`.
  App CSS owns layout, canvas rendering, touch targets, and glass surfaces.
  Canvas design documents render in isolated frames and have their own tokens and components.
- Add tests at the interface that exercises the behavior. Avoid tests that merely
  restate implementation details or snapshot generated shadcn markup.

See [architecture](docs/architecture.md) for the source map, rendering model,
known limitations, and access rules.

## Agent instruction text

Use short sentences, active voice, and direct verbs in MCP descriptions and skill files.
Keep one action per step and use the terms in [CONTEXT.md](CONTEXT.md).
Remove repeated rules and examples that do not clarify a decision. Keep field meanings and constraints explicit.

Startup text should identify Sharpner and point to `read_skill()`.
Keep the shared workflow in `worker/skills/sharpner/SKILL.md`.
Put task details in its references. Load only the files needed for the task.

Use [ASD-STE100](https://www.asd-ste100.org/) writing principles and
[Anthropic's skill-creator guidance](https://github.com/anthropics/skills/blob/main/skills/skill-creator/SKILL.md).
Keep technical names, code, and API identifiers exact.
Full STE dictionary compliance requires a separate vocabulary review.

## Deploy your own instance

Running it on your own machine is the intended use. A deployment gives out no designs
until you name its host in `ALLOWED_HOSTS`, and from then on it is open to anybody who
finds it. Put a login in front of the whole host first, such as
[Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/).
Agents have to pass that login too. Let `/a/*` past it: the browser that makes previews and
screenshots loads uploaded images from there, and every address holds a random key.

```sh
pnpm exec wrangler login
pnpm exec wrangler d1 create sharpner
pnpm exec wrangler r2 bucket create sharpner-files
```

Copy the new D1 database ID into `wrangler.jsonc`. Choose your own Worker,
database, and bucket names if needed; if you rename the database, update the
`db:migrate` and `deploy` scripts in `package.json` too.

Set `ALLOWED_HOSTS` in `wrangler.jsonc`'s `vars` to your host. The environment variable of
the same name wins over it when it is set. Both are read when the app is built:

```sh
pnpm deploy
```

The deploy command builds the app, applies remote D1 migrations, and deploys the
Worker. Durable Object migrations are managed by Wrangler. Account for Browser
Rendering usage if you keep that optional binding.

## Pull requests

Explain the trigger, resulting behavior, and relevant verification. Keep unrelated
cleanup out of a bug fix. The latest `main` is the supported version; report
security issues through [private vulnerability reporting](SECURITY.md).

Contributions are distributed under the repository's [MIT license](LICENSE).
