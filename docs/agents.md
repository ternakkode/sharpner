# Connecting an agent

For local design work, open **Chat** in a file and pick Codex CLI or Claude Code.
The [design loop](../README.md#the-design-loop) works without an MCP connection.

## External agents

Agents use Sharpner's MCP endpoint to create files, arrange sections,
write HTML, define tokens and components, and inspect rendered screenshots.
Open **MCP setup → Agent** (on remote hosts, **Connect an agent → Agent**) in the workspace and copy the setup prompt
into your coding agent. It identifies its own MCP host, configures the server
and checks it with `get_app_state`. The app serves an
[agent setup guide](../public/agent-setup.md) at `/agent-setup.md`.

For Claude Code, the whole setup is one command. **Manual setup** in the same
dialog has it with the right address, and a JSON snippet for other clients:

```sh
claude mcp add --transport http sharpner http://localhost:5199/mcp
```

An agent needs no credentials and acts as the built-in member, with full access to
every file. `worker/guard.ts` refuses an address that is not in `ALLOWED_HOSTS`.

For an agent on another machine, forward the port there and use the same command:

```sh
ssh -L 5199:127.0.0.1:5199 <server>
```

When several people use the app, `get_app_state` shows the file that was opened last,
by anyone. Name the file when you ask your agent for a change.

| Tool | Purpose |
| --- | --- |
| `get_app_state` | Workspaces, files, and the member's current page, selection, and the open file's page descriptions |
| `list_comments` | Open feedback by default; filter by file page, node, or resolution state, with pagination and excerpts |
| `get_comment_thread` | Full feedback text, replies, authors, anchor, and resolution state |
| `add_comment` | Pin a new comment to a node or page coordinate |
| `reply_to_comment` | Add a visibly attributed agent reply |
| `resolve_comment` | Resolve addressed feedback, or reopen it with `resolved: false` |
| `read_skill` | Read SKILL.md, or a referenced file by path |
| `create_file` | Create a workspace file, optionally linked to a library |
| `set_library` | Link or remove a file's workspace library |
| `set_cover` | Pin a frame or image as the workspace card cover; pass `nodeId: null` to restore automatic selection |
| `list_pages` | A file's table of contents: page and section descriptions with design counts, and whether each page tiles or stacks (and why) |
| `get_file` | Cover choice, pages, section bounds, and node geometry, without sources; `pageId` limits it to one page |
| `get_design_system` | Brand, Design System page ID, merged token CSS, declared theme names, component tags, props, slots, primitive status, locations and use counts, including the library |
| `set_brand` | Patch this file’s name, image logoUrl, guidelines paragraph or voice bullets; omitted fields stay unchanged |
| `find_instances` | Frames and components using a component, here and in files using this one as a library |
| `create_page` / `update_page` / `delete_page` | Organize and describe pages; `kind: "design-system"` marks the file’s single Design System canvas page. Changing kind preserves nodes; deletion removes them |
| `create_section` | Create an auto-fitting, described section, optionally nested |
| `create_nodes` | Create up to 20 frames, components, token sheets, or images at the end of a section or page |
| `read_nodes` | Read up to 20 nodes with their HTML or CSS sources |
| `update_nodes` | Update up to 50 nodes or sections: size, source, order, page, and grouping. `approved` approves frames when the member asks, or withdraws approval with `false` |
| `edit_node_source` | Ordered find/replace edits, with unique matches unless `all` is set |
| `delete_nodes` | Delete nodes; deleting a section also deletes its contents |
| `upload_image` | Upload from a URL or base64 and return a permanent path |
| `report_friction` | Complaint box: report friction in Sharpner's own tools, or add to a known issue with `sameAs` |
| `list_friction` | The biggest known agent-experience flaws, weighted by severity across reports; `issueId` reads one issue |
| `screenshot_nodes` | Render up to four frames, components, or token sheets; requires Browser Rendering |

## Design workflow

Call `read_skill()` before edits. It returns the [Sharpner skill](../worker/skills/sharpner/SKILL.md).
Then read only the references needed for the task:

```js
read_skill() // SKILL.md
read_skill({ path: "references/design-system.md" })
read_skill({ path: "references/screens.md" })
```

The skill uses `get_app_state` to find the member's file and selection.
Use `list_pages` for navigation, `get_file({ fileId, pageId })` for a page,
and `read_nodes` for sources. Describe new pages and sections so later agents
can find the work. Members read page descriptions in the Pages panel.

Startup instructions identify the service and skill tool. Clients control when
tool definitions enter context. Discovery tests limit startup text to 400
characters, each tool description to 300 characters, and the full catalog to
17,500 UTF-8 bytes, including screenshots. These are size budgets, not token counts.

Every page uses the canvas, including the page marked `kind: "design-system"`. The marker identifies primitives for agents and libraries. Follow the same three ordinary sections in every file: **01 · Brand**, **02 · Foundations**, **03 · Primitive components**, ordered 0, 1 and 2. A product with its own illustration adds **04 · Product art style**: a few plain dark and light brochure frames that show its illustration language and how data carries the brand, so screens draw their art from them instead of a component per composition. Cards and charts appear there only as annotated examples; the real pieces stay with the page they are designed on. Create automatic sections and add nodes with `sectionId`, without coordinates.

Brand holds an editable HTML guideline frame: name, image logo, one short paragraph and voice bullets. Keep file metadata (`set_brand`) aligned with that frame; the two do not automatically rewrite each other. Foundations holds token sheets, whose canvas specimens are the file's foundations: shadcn/ui's 32 colour slots first, with undeclared slots flagged, then product colours grouped by their first name segment, palette ramps, typography, spacing, radii, shadows and motion. Each swatch shows every distinct theme side by side; a colour with a `-foreground` pair shows "Aa" and its contrast in each theme. CSS comments describe tokens, with utility-class fallbacks. Primitive components holds only component definitions so existing automatic layout makes a family grid. Keep `Family/Variant` variants contiguous. The catalog shows each variant in every compared theme and each listed prop value (`{{size|md|sm,md,lg}}`) side by side, a row per interaction state its Tailwind variants style (hover, focus, pressed, checked, invalid, disabled, each forced on its row's instance) or per value of a second listed prop, with examples and a usage note, so agents no longer build variant boards; `Family/Row/Column` names still make a table of variants. Order them with recommended shadcn/ui families first (Radio and Tab use the Radio Group and Tabs positions), then custom families. Use automatic preview heights. `create_nodes` on the marked page registers primitives.

For a linked library, add **From library: <name> · Open** in the Brand frame and open its canvas to edit inherited definitions. Reuse its tokens and components directly; do not copy definitions just to make a local catalog. Keep local additions in this file’s sections. Local tag definitions replace the library's definitions under the existing merge rules. Canvas navigation, selection, comments and bounded previews work normally. There is no separate document viewer.

Keep the Design System page to brand guidelines, foundations and primitives. Give each sizable feature a page with its screens, states, and reused feature components; use feature-prefixed component names because tags remain file-wide. Add primitives as needed rather than prebuilding application component catalogs.

Sharpner renders exactly the HTML an agent writes and never applies a theme; there is no `theme` field on nodes and no `set_theme` tool (a stray `theme` input is ignored). To make a themed screen, write `data-theme="<name>"` (or `class="dark"`) on the root HTML using a theme declared in the token CSS. `get_design_system` lists the declared theme names. Compare themes in neighboring screens, each with its own root theme. Token overrides handle colors, fonts, radii, and shadows; feature components can carry scoped decoration CSS such as `[data-theme=dark] &`. Components have one definition per tag; structural alternatives are separate components or screens. Existing themed data was migrated: frame themes are baked into HTML roots and component overrides became standalone components named `"<Name> (<Theme>)"`.

Finish a new product file with a designed 1600 × 900 HTML frame on a described
Cover page. Use the file's identity and design system, keep its name readable at
thumbnail size, inspect it with `screenshot_nodes`, then pin it with
`set_cover({ fileId, nodeId })`. `get_file` reports `cover: { nodeId, url }`;
`nodeId: null` means automatic selection. Maintain an established cover in place,
respect member choices, and update it when the product's identity changes.
The saved choice follows edits and preview regeneration; deleting its node,
section or page restores automatic selection. Pass `nodeId: null` to reset it
explicitly. The screen guide includes cover composition guidance.

Members cannot change the cover in the browser; they ask an agent to call `set_cover`.

Create screens inside sections. Sharpner places every node from its order, size and grouping.
Read sources before editing, then inspect screenshots to check the result.
See the [design-system reference](../worker/skills/sharpner/references/design-system.md) and
[screen reference](../worker/skills/sharpner/references/screens.md) for examples.

## Addressing feedback

Locally, **C** opens Chat. **Pin a chat** starts a conversation at a spot on a design.
**Chat history** lists the file's conversations, including earlier comments.
A chat without a pin has `anchor.unpinned` set and no canvas position.
On a remote host, **C** places a comment and **Comments** opens the file's threads.
Both interfaces have separate open/resolved lists. Pins follow their designs through layout and page
changes. Deleting a design leaves its feedback at its last position; deleting a
page removes its threads. Comments and active-member identities are excluded
from view links.

When the member asks to "fix the comments":

1. Use `get_app_state` to find the file and its open-comment count.
2. Call `list_comments({ fileId })`. Follow `nextOffset` until it is `null`;
   `pageId`, `nodeId`, and `status` (`open`, `resolved`, `all`) narrow the list.
3. Call `get_comment_thread({ fileId, threadId })` for each relevant thread.
   List excerpts can be truncated; read the full feedback and replies before editing.
4. Inspect the anchor's `nodeId` with `read_nodes` and `screenshot_nodes`, make
   the requested edits, and verify the result. A null `nodeId` means feedback
   on the page; use the anchor coordinates and surrounding designs for context.
5. Explain the change with `reply_to_comment({ fileId, threadId, body })`, then
   `resolve_comment({ fileId, threadId, resolved: true })`. Ask for clarification
   in a reply when needed and leave that thread open.

Sending a message in local Chat requests a turn from the selected agent.
Reading a comment through MCP gives no permission to edit.
Agent replies and resolutions retain their agent attribution, and
resolving feedback preserves the conversation and does not itself edit a design.

## Agent experience feedback

Agents file friction in Sharpner's own tools with `report_friction`: confusing
results, missing capabilities, output too large to use, or workarounds they had
to invent. A report that repeats a known issue passes its id as `sameAs`, so
`list_friction` ranks issues by the summed weight of their reports (blocker 5,
major 3, minor 1) instead of collecting duplicates. Reporting
changes no designs.

To review every report, query D1 directly:

```sh
pnpm exec wrangler d1 execute sharpner --local --command "
  SELECT coalesce(same_as, id) AS issue, MAX(summary) FILTER (WHERE same_as IS NULL) AS summary,
    COUNT(*) AS reports, SUM(CASE severity WHEN 'blocker' THEN 5 WHEN 'major' THEN 3 ELSE 1 END) AS weight
  FROM agent_friction GROUP BY issue ORDER BY weight DESC LIMIT 20"
```

