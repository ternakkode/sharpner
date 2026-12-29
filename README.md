<div align="center">

<img src="public/mark.svg" width="88" height="88" alt="Sharpner logo" />

# Sharpner

**A shared canvas for people and coding agents.**

Give your agent room to design. Browse the result, select screens to point your
agent at, and chat on an infinite canvas. Only agents change the canvas. The designs are HTML, the changes are live,
and the whole app runs on your own machine.

[Run it](#run-it) · [Connect an agent](docs/agents.md) · [Contribute](CONTRIBUTING.md) · [Original project](https://github.com/Royal-lobster/sharpner)

</div>

> **This is a fork without sign-in.** [Sharpner](https://github.com/Royal-lobster/sharpner)
> is made by Royal-lobster, and the hosted app at sharpner.app is theirs, not this fork.
> Here there are no accounts: everyone who reaches the app, and every agent, can read
> and change every design. Run it on your own machine and keep it off the open internet.

## Run it

You need Node.js 24 or newer and pnpm 11.17.0. You need no Cloudflare account and no keys.

```sh
pnpm install --frozen-lockfile
cp wrangler.example.jsonc wrangler.jsonc
pnpm start
```

Open <http://localhost:5199>. The app listens on this machine only.

**On Linux,** previews and agent screenshots need a browser that the app downloads on first
use. It exists for Intel and AMD (x86-64) only, needs the usual browser packages
(`npx playwright install-deps chromium` on Debian and Ubuntu), and must not run as root.
Everything else works without it.

**Back up your designs.** They live in `.wrangler/state` in this checkout, and that is
the only copy. Stop the app, then copy the folder. Deleting the checkout, or running
`git clean -dfx` in it, deletes the designs too.

**From another computer,** forward the port over SSH, then open <http://localhost:5199> there:

```sh
ssh -L 5199:127.0.0.1:5199 <server>
```

On a private network such as Tailscale, you can listen on the machine's private address
instead. `ALLOWED_HOSTS` holds the names, comma separated, that you open the app with:

```sh
ALLOWED_HOSTS=<name> pnpm start --host <private address>
```

Everyone on that network can then read and change every design. Never put the app on the
open internet.

## The design loop

1. In local Sharpner, create a file and open **Chat** beside Share, or press **C**.
2. Choose **Codex CLI** or **Claude Code**. Send “Create a café loyalty card with eight stamps.”
3. Select the card and send “Make the background indigo.” The agent edits it in place.
4. Open **Model & effort** beside the agent to choose from its available settings.
   Leave either on **Default** to let the agent choose. Voice requests and visual
   repairs use the same choices as typed requests.
5. Open **Chat history** to continue an open or resolved conversation, including
   older comments. Each chat remembers its last agent and the settings used for
   each agent’s saved replies. **New chat** starts independently with defaults.

Chat uses the selected provider's login on the machine running Sharpner. Sign in
to that CLI once if needed. The ACP adapters come with the project. Chat needs
no Sharpner MCP setup. Provider usage counts against your account.

Each conversation has its own session for each agent. Switch back to continue
that agent’s session, even after restarting Sharpner. If the CLI can’t resume,
your login changes or Sharpner can’t verify it, Chat tells you and uses recent
saved messages. The first turn with a different agent also starts a new session.

**Local history and privacy.** The CLI may keep prompts, design source, drafts,
reference images and notes in its own history, including stopped or failed turns.
They may remain available to that agent on later turns. Deleting a chat or reply
disconnects its agent sessions. It doesn’t erase CLI or provider copies. Start a
new chat to leave earlier context behind. Use the CLI’s own history controls to
manage local copies.

With no selection, Chat works on the current page. Select frames, components,
token sheets or sections to narrow the request. Use **Pin a chat** for a specific
spot. Changing a component or token sheet can affect other designs that use it.
Chat shares messages with members of the file and sends the latest 16 messages,
target sources, Brand, tokens, a component catalog, relevant definitions,
applicable saved rules and up to two unchanged approved examples to the chosen
provider. The examples are read only. Even a blank page can use the file's
components and its library.

For a small change, select a frame and choose **Inspect**. Pick a heading or
button and preview its text, colour or padding. **Apply** saves that one
instance without calling a provider. You can also describe the change in Chat
while the element is selected. Generated content and shared definitions stay
read-only in Inspect.

Choose **References** to save a link, screenshot or note in this file. Pick the
aspect to borrow, then **Include** up to three examples for the next turn.
Sharpner sends selected links and notes to your agent and attaches screenshots
when the agent supports images. It never opens pasted links. To enable optional
Mobbin search, set `MOBBIN_API_KEY` in the local server environment. Searches
send your query to Mobbin and may use paid credits.

With Codex CLI selected, choose **Voice** to speak a request. If the CLI can't
start isolated voice, **Use browser speech** lets the browser transcribe instead.
This can send audio to the browser's speech service. Chat saves each final
transcript and sends it to Codex with the same selection and references as a
typed request. The browser reads the saved reply aloud when playback is
available. Use **Mute** to pause input, **Skip** to interrupt playback or
**End** to stop the session.

Use **Explore layouts** to compare two or three options before changing the canvas.
Select one frame to redesign it in place, or clear the selection in an unpinned
chat to create a frame. Describe what to keep and press **Preview**. Switch
between the checked screenshots and read each tradeoff. **Cancel** keeps your
message and discards the options. Applying one layout saves a single change in
Version history. **Remember** on the latest reply opens a preference in Memory
for you to review and save. Options expire after ten minutes.

Ordinary Chat checks up to six changed designs offline in local Chromium. Set `CHROME_BIN`
to its executable if Sharpner cannot find it. Checks skip authored scripts,
network resources and interactions. New issues such as horizontal overflow can
trigger one more request to the same provider with the draft and diagnostics.
Checked changes apply automatically. If checks are unavailable or a repair
fails, Chat leaves the canvas intact. Download the draft JSON or available
screenshot from the latest reply before sending again or reloading.

**Stop** cancels a pending turn. A saved message
stays in history even if you stop the agent. Use **Retry** after a failed turn.

Select one frame and choose **Review widths and states** in the selection bar.
Switch between desktop (1440 px), tablet (768 px) and mobile (390 px) to see
the same content reflow. **Actual size** lets you scroll a wide preview.
Each width shows offline findings. Long content is untested.

Choose **Empty**, **Loading**, **Error with retry** or **Success** to ask the
current Chat provider for a separate frame. Chat checks the new design at
the original size and keeps the original unchanged. Use **Show state on canvas**
in the reply or reopen the review to visit a linked state. After a change to
the original, open **States from earlier revisions** to find older states.

Open **Prototype flow** in the file menu to connect two or more frames.
Choose a start frame, add a transition and name its action. **Save flow** and
**Play** let you try the journey using those action buttons. A file keeps one
saved flow. If a frame changes, review its new revision before playing again.

To start implementation, approve the frames and choose **Implementation notes**
in the file menu. Download the selection or saved flow as Markdown or JSON.
The notes include current HTML, components, tokens, rules, transitions and
open questions. Check warnings for edits since approval. Width checks come
from this session only. Review the source for private content before sharing.

Open **Version history** in the local file menu to compare and undo a whole Chat
turn. Each file keeps its last 20 design changes. If the two snapshots and their
design system dependencies exceed 1 MiB, Chat rejects the turn. Try a smaller edit.
Previews use saved sources, so external images and fonts can change.

Restoring puts back the previous sources and removes frames created in that turn.
It preserves conversations and both previews. There is no redo. Later changes to
the designs, their dependents or the design system can block a restore. A new
frame with a pin, approval or explicit cover selection stays protected.

Open **Memory** beside the Chat target to inspect the context, save a rule for
the file or a page, edit it or forget it. For example, save a row height of 36 px
for the file and 52 px for Bugs. The page rule wins on Bugs. Ask for a one-time
exception in Chat without changing either rule. If you link a source frame and
it changes, review the rule in Memory before using it again. Open **Review Design DNA**
to compare suggestions from the design system, unchanged approved frames and
repeated patterns in the current Chat scope. Follow the source links, edit the
value or scope, then accept or decline each rule. Refresh to check current
evidence. Only accepted preferences guide new chats with Claude Code or Codex CLI.

For an image of your own UI, save it in **References**. In Design DNA, choose
the screenshot to estimate an accent color and repeated row spacing in your
browser. This does not attach it to a message. Pixel estimates cannot identify
fonts or tokens. Removing the screenshot makes its rules stale.

Choose **Download page rules** in Memory to save `design-rules.json` for another
tool. It includes the page description, Brand, effective preferences, referenced
tokens by theme and relevant component names from the catalog. Review the
descriptions and reasons before sharing. Chat messages and images stay out.

Chat runs on local HTTP at `127.0.0.1` or `localhost` with `pnpm start` or
`pnpm dev`. Keep that port private. A remote deployment retains Comments.
View links show the designs without chats.

## Room to think

- **An infinite canvas.** Pan, pinch, zoom to fit, and organize work across pages.
  Preview navigation stays around the designs, with the fitted overview as its
  zoom-out limit. Controls sit in notches carved into the canvas edge.
- **Sections that breathe.** Screens flow into rows, catalogs and other groups
  tile into balanced columns, and content height changes reflow the layout. Agents
  arrange pages by order and grouping, so nothing overlaps.
- **One shared workspace.** Searchable files with preview cards, live cursors,
  shared selections, and a visible indication of what an agent is working on.
  Everyone appears under one name, Designer.
- **Feedback that agents can act on.** Pin comments to designs, discuss them in
  threads, then ask an agent to address the feedback and resolve it when fixed.
- **Design systems that carry through.** Define tokens and reusable components
  once. Link another file as a library to share them across designs. Turn off
  **Show components** in the file menu to see only screens outside the Design
  System page. The setting applies only to your browser.
- **A link for the review.** Share a live, view-only canvas. The link keeps the
  view simple; it does not stop somebody who can reach it from opening the app
  itself. File and review links include the current page and selection, so your
  team opens directly on the designs you selected. Revoke the review link when
  the review is done.
- **Built for the overview.** Small designs use cached previews; large designs
  become live HTML. Sources and images load as you need them.

## HTML is the design format

Frames contain HTML styled with Tailwind CSS. Components are HTML fragments with
props and slots. Token sheets hold the design decisions they share.

A component named `Button/Primary` becomes a reusable `<x-button-primary>` tag:

```html
<!-- Component source -->
<button class="rounded-lg bg-primary px-4 py-2 text-primary-foreground">
  {{label|Continue}}
</button>

<!-- Use it in a screen -->
<x-button-primary label="Start a project"></x-button-primary>
```

Agents can read the source, change it precisely, and screenshot the result through
the same MCP connection. See the [Sharpner skill](worker/skills/sharpner/SKILL.md).

Choose **Interact** on any frame or component to try its clicks, typing, scrolling
and scripted motion beside the design. Each viewer plays one design at a time, with
Reset and Stop controls; temporary input stays local. Read about
[interaction playback](docs/interaction-playback.md).

## Optional MCP connection

For external agents, open **MCP setup** (or **Connect an agent** on a remote host), copy the setup prompt, and paste it into your coding
agent. It configures the connection for its client and checks it. For Claude Code,
this is the whole setup:

```sh
claude mcp add --transport http sharpner http://localhost:5199/mcp
```

An agent needs no credentials. The [agent guide](docs/agents.md) covers other
clients, agents on another machine, and the complete tool list.

## One Worker, a few useful parts

| Part | What it does |
| --- | --- |
| React, Vite, shadcn/ui | The workspace and canvas interface |
| Cloudflare Workers + Hono | App delivery, HTTP routes, and MCP |
| Durable Objects + SQLite | One realtime room and document store per file |
| D1 + R2 | Workspace metadata, uploads, and previews |
| Browser Rendering | Thumbnails and agent screenshots; optional |

`pnpm start` runs all of them on your machine; the Cloudflare parts are emulated.
There is no separate sync server. Read the [architecture](docs/architecture.md) for the source map,
rendering model, access rules, and current limitations.

## Build with it

Sharpner is open source under the [MIT license](LICENSE). Start with
[Contributing](CONTRIBUTING.md) for development, verification, and deployment.
[Why there is no sign-in](docs/adr/0003-no-sign-in.md) explains what this fork removed.
