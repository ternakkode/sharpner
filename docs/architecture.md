# Architecture

Sharpner is one Cloudflare Worker, which `pnpm start` runs on your own machine. The
browser, REST routes, and MCP tools share a file model; each file has one SQLite-backed
Durable Object to serialize edits and fan out changes.

## Finding your way around

| Module | Responsibility |
| --- | --- |
| `src/App.tsx` | Routing and workspace bootstrap |
| `src/Home.tsx` | Workspace file grid, search, and agent connection |
| `src/search.ts` | Search matching: files by name and library name, pages by name, description and section |
| `src/Editor.tsx` | File lifecycle, page organization, sharing, and presence |
| `src/Memory.tsx`, `shared/memory.ts`, `worker/memory*.ts`, `worker/chat-context.ts` | Local Chat rules, storage, preview and provider context |
| `src/Comments.tsx`, `src/chat.ts` | Chat, pinned conversations, selection context, history and mentions |
| `tools/agent/`, `worker/local-agent.ts` | Local Vite server, ACP adapters and conditional FileRoom writes |
| `src/Notifications.tsx` | The mention bell on Home and in the file, backed by `src/notification-store.ts` |
| `src/presence.ts` | Active member grouping across tabs and pages |
| `shared/design-system.ts` | Brand validation and token metadata for canvas specimens |
| `src/Canvas.tsx` | Camera, gestures, selection, and canvas composition |
| `src/canvas-location.ts` | URL-backed page and selection, deep-link resolution, and navigation history |
| `src/canvas-marquee.ts` | Marquee area, the selection it covers, and when a drag commits it |
| `src/canvas-layout.ts` | Recent page geometry, catalog labels, and navigation bounds |
| `src/canvas-render-plan.ts` | Viewport culling, preview layers, and live-content budgets |
| `src/live-frame.tsx` | Sandboxed live documents and no-flicker document swaps |
| `shared/component-scope.ts` | The components a live or playback document uses, so unrelated component edits leave it alone |
| `src/InteractionFrame.tsx`, `shared/interaction-document.ts` | Disposable viewer-local playback and its input/resource policy |
| `src/canvas-navigation.ts` | Content bounds, fitted overview, and camera constraints |
| `src/room.ts` | Realtime client, presence, and demand-loaded sources; it never sends canvas edits |
| `src/thumbnail-cache.ts` | Bounded image loading and decoded-pixel budget |
| `src/preview-loader.ts` | Batched preview transport, bitmap decoding and request backpressure |
| `src/touch-gestures.ts` | Touch navigation state machine |
| `src/components/ui/` | shadcn/ui primitives |
| `worker/index.ts` | HTTP routes |
| `worker/guard.ts` | The only protection: which hosts the app answers to, and refusing other websites |
| `worker/member.ts` | The one built-in member and workspace |
| `worker/data.ts` | Workspace-scoped D1 queries and file operations |
| `worker/assets.ts` | Asset and preview-batch delivery from R2 |
| `worker/viewer-access.ts` | Fencing for share-link lookups that race a viewer revocation |
| `worker/room.ts` | Per-file persistence, realtime sync, and preview queue |
| `worker/comments.ts` | Transactional SQLite comment storage and anchor lifecycle |
| `worker/notifications.ts` | Mention recipients and the D1 notification inbox |
| `worker/mcp.ts` | Agent tools and input validation |
| `worker/skills/sharpner/` | The skill and references agents read through `read_skill` |
| `worker/friction.ts` | Agent friction reports, deduplication, and ranking |
| `worker/render.ts` | Shared document loading, compiled thumbnail CSS, and single-capture previews |
| `worker/render-sprite.ts` | Sprite previews: many nodes' documents in one page, laid out, captured once and cropped |
| `worker/thumbnail-queue.ts` | Shared browser admission, fair file/workspace turns, and automatic rendering budgets |
| `worker/render-host.ts`, `tools/render-host/` | A machine that lends its Chromium for previews and screenshots, with Browser Run as the fallback |
| `worker/thumbnail-policy.ts` | Automatic preview budgets and queue limits, including the temporary `BACKFILL` exception |
| `worker/thumbnail-css.ts`, `worker/render-fonts.ts` | Compiled Tailwind CSS and prepared fonts for rendered previews |
| `shared/types.ts` | Wire messages, documents, and design-system composition |
| `shared/build.ts`, `src/stale-build.ts` | The deploy a bundle came from; a tab whose room `init` reports another build reloads once (or offers to, while someone types) |
| `shared/approvals.ts` | Which nodes can be approved, and whether an approval still matches the design |
| `shared/comments.ts` | Comment input limits and node-relative pin coordinates |
| `shared/mentions.ts` | `@Name` parsing, suggestions and highlighting for comment mentions |
| `shared/layout.ts` | Section geometry shared by canvas, tools, and screenshots |
| `shared/specimens.ts` | Component and token-sheet presentations |
| `shared/themes.ts` | Theme names declared in token CSS |
| `shared/bake-theme.ts` | Writes a former theme selection into HTML, for the theme-removal migration |
| `shared/thumbnails.ts` | Preview selection for a node |

Read [CONTEXT.md](../CONTEXT.md) for the vocabulary before changing the file model.
A workspace holds the files; a file contains pages; a page contains nodes.

## Design systems and libraries

Every page renders through the existing Canvas, including the file's optional page marked `kind: "design-system"`. The marker identifies primitive definitions for MCP and libraries; it no longer switches to a document viewer. Omitted kind remains an ordinary canvas page. A `page.put` choosing another Design System page atomically unmarks the previous one. The separate `page_kinds` SQLite table remains compatible with older writers, and changing kind never edits or deletes nodes.

The agent convention is three ordinary sections in order: **01 · Brand**, **02 · Foundations**, **03 · Primitive components**. Brand is an editable HTML guideline frame; Foundations contains token sheets; Primitive components contains only component definitions in an automatic catalog. Existing section layout groups family variants into rows and wraps them, using explicit sibling order rather than a separate layout engine. A family whose every variant is named `Family/Row/Column` lays out as a table instead (`familyRuns` and `catalogLabels` in `shared/layout.ts`): rows and columns follow first appearance, and the canvas raster draws the table: a dashed box, a header row of column names, a first column of row names, and dashed rules between cells, in place of each cell's label. Inner rules and headers drop out when zoomed too far to read; the box stays. Labels never simply disappear: a screen, component or family name the gap above its node can no longer hold becomes a chip inside the node's top-left corner (raster and DOM layers alike), a nested section title moves inside its section, and a section whose designs are too small on screen to label counts them in its title. Component previews and screenshots never include these rules. A catalog more than 1.5× taller than wide stacks its family rows in height-balanced columns (`catalogLayout` in `shared/layout.ts`), so long Design System pages stay roughly square; smaller catalogs keep one column. Agent guidance recommends shadcn/ui families first and keeps custom families after them. Feature screens and product compositions stay on their feature pages.

Brand metadata (`name`, image `logoUrl`, `guidelines`, `voice`) remains in room metadata and synchronizes through `brand.set` patches and init/sync messages. MCP exposes `set_brand` and `get_design_system`; metadata does not generate or rewrite the guideline frame. It survives page conversion/deletion. Library catalog metadata remains available to agents. The canvas displays local nodes; an ordinary link in the Brand frame opens the library's Design System canvas to inspect or edit inherited content, without copying its definitions. Local tokens and components override inherited definitions under the existing merge rules. Libraries do not re-export inherited catalogs. No document-specific iframe, preview controls, panels or comment mode remain.

- **Token sheets** (`kind: "tokens"`) contain Tailwind v4 CSS. For example, `@theme { --color-primary: #4f46e5; }` makes `bg-primary` available in every frame. Token sheets render as visual specimens. Named `[data-theme="dark"]`, `[data-theme="uwu"]`, or other equality selectors override token values; existing `.dark` overrides also work. These are theme contexts that screens opt into by writing `data-theme` (or a class) on their own root HTML. Sharpner never applies or switches a theme: there is no file-wide theme (removed 2026-11-01), no per-frame `theme` field and no component theme overrides (both removed 2026-11-02), and no document theme script, per-theme thumbnail cache or live-iframe theme hot-swap. A migration baked each formerly themed frame's theme into its HTML roots (`data-theme` and class on `<html>`/`<body>`) and renamed each component theme override to a standalone component named `"<Name> (<Theme>)"`. Theme names are still discovered from merged token CSS, including the library, and `get_design_system` lists them. Token sheets render as the file's foundations (`tokenSheet` in `shared/design-system.ts`, drawn by `tokenSpecimen` in `shared/specimens.ts`): shadcn's colour slots, then product colours grouped by name, palette ramps (five or more numbered steps outside `--color-`), typography, spacing, radius, shadow and motion. Each distinct theme is a column inside every swatch, Dark first; themes with identical values share one column. A sheet that declares only a light alternative (`.light`) is dark at its root; otherwise the root is Light. Each column redeclares every token in its theme, so `var()` chains resolve inside it. Contrast, `calc()` radii and spacing resolve in the browser. Components hold one definition per tag; instances expand with it. Themes can change colors, fonts, radii, and shadows; scoped feature CSS can add decoration, while structural alternatives are separate components or screens. Web-font `@import url(...)` declarations become stylesheet links.
- **Components** (`kind: "component"`) contain reusable HTML. The name sets the tag: `Button/Primary` becomes `<x-button-primary>`. `{{label|Continue}}` takes an instance's `label` attribute or its default; `<slot></slot>` takes the instance's children. Components can compose other components. Tags are file-wide and names must remain unique, so feature components use a prefix such as `Portfolio/AssetRow` → `<x-portfolio-assetrow>`. Placement on a feature page conveys ownership, not visibility. Components have one definition per tag; theme differences go in token values or scoped CSS, and structural alternatives are separate components. Variants such as Primary/Ghost are distinct from themes such as Light/Dark/UwU.
- **Libraries** are ordinary files. A file can use one library from its own workspace, linked with `set_library`. The library contributes its own token sheets and components; the consuming file's definitions take precedence. Library edits update dependent files and regenerate affected thumbnails. Libraries export all their own definitions regardless of page, so use a dedicated foundations-and-primitives file to share across products. Libraries do not re-export their own linked libraries.

```html
<x-card title="Assets">
  <x-portfolio-assetrow title="USDC" meta="Ethereum" value="1,204.50"></x-portfolio-assetrow>
</x-card>
<x-button-primary label="Add money"></x-button-primary>
```

Components use light-DOM custom elements so Tailwind works inside them. Editing a component updates frames that use it, including through other components. Renaming it changes its tag, so its instances must also be updated. Instances support props and slots rather than arbitrary overrides of inner elements.

Agents call `read_skill()` before edits. It returns [SKILL.md](../worker/skills/sharpner/SKILL.md), which links to task references. The same tool reads those files by path. Startup instructions stay short. For product design, agents read `get_design_system`, reuse existing definitions, and inspect screenshots. See the [design-system reference](../worker/skills/sharpner/references/design-system.md), [screen reference](../worker/skills/sharpner/references/screens.md), and [architecture decision](adr/0001-html-native-design-system.md).

## Rendering and loading

Live previews, catalog specimens and token sheets render in the browser with the tab's own bundle. `vite build` stamps one build id into the browser and Worker bundles (`shared/build.ts`), the FileRoom sends it in every socket `init`, and a tab on an older bundle reloads once per server build so it never draws with code the server no longer uses. `vite dev` and tests use `dev` and never reload.

Workspace cards use a file's **cover**. An agent can pin an ordinary
frame or image with the `cover.set` operation (`set_cover` over MCP).
The FileRoom stores the chosen node ID in metadata and resolves its latest
preview through the existing thumbnail pipeline, mirroring the resulting URL
into D1's `files.cover`. The choice survives edits and room hibernation; a
pending first preview uses an automatic fallback without losing the pin.
Deleting the chosen node, its containing section or its page clears the choice.
`get_file` reports the choice and URL, while socket init/sync messages carry
`coverNodeId` to keep the canvas current. Agent-authored covers conventionally
live as fixed 1600 × 900 HTML frames on a described Cover page.

Layout is automatic everywhere. `layoutRects` in `shared/layout.ts` places every
node from its order, size and section: nodes in rows, consecutive sibling
sections tiled in columns, and each page's top-level nodes the same way from the
origin. Nothing is positioned by hand, so nodes never overlap. A run of sections
that holds screens picks the column count closest to a 1.6:1 block from stored
heights; heights a live view reports move a section down its column but never
into another, so every viewer and agent sees the same columns. Stored x/y remain
in FileRoom storage but layout ignores them. The migration that made every
section automatic lists the formerly free sections under the `freeSections` meta
key.

The canvas keeps layouts for the active page and two recently visited pages. It caches
rectangles and catalog labels by page snapshot, separately for views with and
without components. Edits and live heights replace the affected page snapshot.
Moving a node invalidates both pages. The room keeps page membership in file
order, so rebuilding either snapshot only visits nodes on that page. A reconnect
replaces all page snapshots. Preview and source revisions leave the page list's
search index intact unless the page metadata, design counts or sections change.
Pages with at least 128 nodes can query a spatial index for viewport rendering,
hit testing and marquee selection in layout order. A full-page view skips the
tree. Partial views partition packed node positions in place. The render plan
keeps only the highest-ranked candidates up to each live and image budget.

An updated preview with unchanged layout inputs reuses the rectangles,
catalog labels and spatial index. A live height change keeps the column
boundaries chosen from stored heights. Changing those stored inputs triggers
a new search. Trial columns compute sizes and only the winning arrangement
allocates final offsets.

The canvas groups camera input and live height reports by animation frame.
During a pan or pinch, the grid, raster and live layers move together inside a
small painted margin. The canvas repaints at the boundary, at a zoom limit,
when the scale changes by more than 12% from the last paint, and when motion
stops. Hit testing and the zoom readout follow the latest camera sample.
Page switches within a file reuse recently decoded previews under the same
entry and pixel limits. Each new canvas replaces the draw callback and the
viewport's pending requests. Closing the editor releases both caches.
Peer cursors and live sources notify their own subscribers. Decoded previews
and agent effects can repaint the Canvas 2D layer without rendering the editor.
Between image loads and viewport changes, agent animations repaint only the
rectangle enclosing the active effects. On a settled canvas, ongoing traces
can run on a separate transparent surface of up to one megapixel. Canvas 2D
starts immediately. For at least eight simultaneous raster traces, a stable
view can load `src/gpu-traces.ts` and draw the highlights in a single WebGPU
call. The device receives rectangles and animation timing. Preview images
remain on the main surface. Missing hardware, initialization errors or device
loss use Canvas 2D. Moving the camera or leaving the page releases the overlay.
Hidden tabs pause paced previews and cancel pending raster requests.

The pages panel indexes section counts by page snapshot and sorts children
when a section opens. Closed sections allocate no child rows. Page search
indexes normalized names and descriptions on the first query. Live height
reports leave the search index intact.

Navigation caches the page's world bounds separately from comment state and
viewport size. Comment summaries, resolution, deletion and HTTP write completion
invalidate navigation without invalidating node geometry. A resolved thread
contributes its pin only while it is active. Resizing the comments panel updates
camera constraints through the visible canvas size.

Only visible nodes, plus a margin, are considered. Rendering switches with on-screen size:

| On-screen width | Rendered as |
| --- | --- |
| Up to about 280 device px, including tiny nodes | Lazy 256px WebP thumbnail on the canvas |
| Larger | DOM node with a 1280px thumbnail |
| At least 360 CSS px, among the six largest, camera at rest | Live sandboxed iframe with source fetched on demand |

A design with a current preview keeps that image while less than one eighth of its
area is visible. The calculation caps each dimension at the viewport size so a
zoomed-in detail can still render live. Interaction playback always stays mounted.
Opening a link to a selection can start live rendering as soon as the fitted camera is ready.

Components can become live from 220 CSS px wide; screen previews use the thresholds above. Without thumbnails, up to twelve nodes can become live from 140 CSS px wide. The low-resolution cache admits a stable viewport working set, capped at 600 images, 16 million decoded pixels, and sixteen concurrent loads. Dense views beyond that budget use boxes until navigation makes room; they do not continuously evict and reload each other. Original image uploads are promoted only for up to eight large, actually visible images.

**Live preview pacing.** Live previews run authored scripts, and a design that redraws on every animation frame
costs that much main thread for as long as it is live. Safari, Firefox and Chrome without
sandboxed-frame isolation run these iframes on the canvas's own thread. There, six live chart
prototypes (about 30 ms per frame each) held a drag to 4–5 camera updates per second. With
isolation, the same prototypes kept a core busy while nobody touched the canvas.
`frameDocument(…, { pace: true })` installs `shared/preview-pacing.ts` before any authored
script, in live previews only; thumbnails and screenshots render without it. The script wraps
`requestAnimationFrame`:

- While the camera moves, the canvas tells every live preview to hold its frame callbacks.
  They run again 220 ms after the camera settles.
- At rest, live previews split one budget of 30% of a core (`PREVIEW_ANIMATION_BUDGET`). A
  frame's cost is measured from its first callback until a task posted from the callbacks
  runs, so the browser's style, layout and paint count with the script. A frame that took
  `spent` ms waits `spent × (1 / share − 1)` ms before the next one. Cheap animations still run
  at the display rate.
- A document's first two frame batches run whatever the pace. A preview goes live once the
  camera settles; if the camera moves again before the design's first frame, the design still
  draws instead of covering its thumbnail with an empty view until the camera stops.

Timers, CSS animations and Web Animations are not paced. Interaction playback documents are
not paced either. Measured on the chart prototypes (Chrome 155, Arc A750, 1728×1000 at 2×, six
live): a drag went from 4–5 to 42–52 camera updates per second on a shared thread. At rest, the
isolated preview process went from 1.06 to about 0.4 cores. The prototypes' CSS animations
still cost the GPU process about 0.4 cores.

Source edits, token edits, edits to a component the document uses, and cold assets
use the fresh-document swap (the warm theme-only update path was removed with theme
switching on 2026-11-02). A live document embeds only the components whose tags
appear in its HTML, scripts and nested components included. The match is textual,
so a tag inside a longer word (`x-row` in `flex-row`) also counts. An edit to a
component the document never mentions builds the same document and keeps its
iframe; HTML that builds tag names at runtime embeds them all. Thumbnails and
screenshots scope each document the same way (`documentDesign` in `worker/render.ts`), so a
sprite of 24 nodes no longer carries 24 copies of a design system that can hold hundreds of
components; before this, a file with a large library and page-sized components exceeded the
FileRoom's memory limit while rendering. Overview admission remains bounded by
the policy above. See [live canvas experiments](live-canvas-rendering.md) for the
measured alternatives and the larger interactive rendering plan.

Any frame or component can be played. Interact admits one disposable
input-enabled document per viewer on top of the normal live budget; it does not
change content revisions, previews or room state. Stop, Reset and Escape control
its lifecycle; input and transient heights stay local. Shared-link viewers can
play designs without editing them. See [interaction playback](interaction-playback.md)
for lifecycle, resource policy and isolation limits.

After the small previews arrive and the camera settles, visible designs at
least 64 device pixels wide can request sharper previews. The raster layer
hands off to DOM images above 280 device pixels. It asks for bitmaps at most
384 pixels wide from the larger preview and keeps the small one until the
upgrade arrives. The sharper queue allows 32 entries, 12 Mi decoded pixels,
two simultaneous decodes and one batch request. Data Saver and limited
connection hints disable optional upgrades. Neither queue fetches live HTML
or original uploads.

Preview batches carry up to 16 WebP images and 1 MiB of data. Version 2
concatenates images in sorted name order. The `x-sharpner-preview-lengths`
header gives each image's length in bytes, with zero for a missing image.
Only complete batches receive immutable caching. The browser can read the
older JSON format and falls back to individual image URLs on failure.
Each loader keeps at most 8 MiB of compressed batches waiting for decode,
accounting for the full backing data of each retained slice. Cancelled decodes
occupy their slots until they complete. With an unchanged viewport, newly
decoded previews repaint only the rectangle containing their tiles. A camera
move or a change to the admitted previews repaints the scene.

Initial sync sends geometry, page metadata and any linked library. The room
requests token sheets and the sources of live designs, using the same scope
walk as rendering to find local component dependencies. Local names shadow
library definitions before their sources arrive. Each response can reveal
nested dependencies. Dynamic tag construction falls back to the full design.
The previous live frame stays in place until the replacement has the required
definitions. Offscreen screens and components share the reusable source cache
of 128 entries and 8 MiB of UTF-16 text. Active sources and required definitions
stay pinned. Matching revisions survive reconnects. Requests allow up to eight
ids per message and sixteen outstanding ids. Responses stream in byte-bounded
batches.

The workspace loads its Home module alongside the bootstrap request for the
member, workspace and file summaries. Later file changes refresh through the
workspace detail route. File search uses indexed names and defers filtering
while the user types. Only the first cover loads eagerly. On eligible
connections, hovering over a file link or focusing a cover warms the editor
code without opening a room.

Direct file and shared links preload the editor and its static imports during
HTML parsing. On member file links, `src/file-opening.ts` starts the metadata
request and socket together while the editor loads. A single linked screen
can fetch its current small preview as soon as the room snapshot arrives.
The editor waits for both metadata and the open room. Unclaimed connections
expire on navigation away or after 15 seconds. Shared links resolve the share
token before opening a room. Both routes skip the workspace bootstrap.

Agent setup and imperative dialogs download on their first action. The dialog
interface captures the initiating control before loading, safely cancels failed
downloads or disconnected controls, and preserves focus restoration.

Hashed build assets under `/assets/` have immutable browser caching, so cached refreshes do not revalidate each JavaScript, CSS, and font file. HTML and API responses retain their separate cache policies. The direct-file preload script runs before the built stylesheet, avoiding a stylesheet wait before editor downloads. Ready canvas content appears immediately, without a blur-and-fade entrance.

On Cloudflare, Worker fetch handlers use Smart Placement to reduce waits on upstream services. Static build assets still serve at the edge. Placement needs traffic to learn suitable locations; inspect `cf-placement` and measure socket readiness and preview loading after deployment. Asset routes use the location's Cache API, so a placement change can initially miss previews cached elsewhere.

The file's Durable Object renders the first edit after a quiet spell at once and debounces later edits in a burst for 1.2 seconds. A shared `ThumbnailQueue` grants one browser slot across automatic previews and explicit screenshots. Automatic work runs whether or not anyone has the file open, so a preview follows an agent's edit, including every screen and component that uses an edited component, without waiting for a viewer. It gives workspaces and files fair turns and prioritizes viewed pages. Daily browser-time budgets bound the bill: 15 minutes per file, 30 per workspace and 90 overall (restored 13 Nov 2026 after nine days without them). A browser session spans up to eight seconds of queue work with four tabs, re-querying between batches of 96. Each tab renders a sprite of up to 24 nodes from one page, one iframe per node, captured once; a node that cannot share a sprite renders alone. A design-system edit does not end the session: revision checks drop the renders it superseded. Idle browser time is billed, so a healthy turn leaves its browser running only when another turn is due at once (its file has previews left, or another file is waiting); the next turn reconnects within 3 seconds or the queue closes the browser. Any other turn closes its browser. Failed pairs retry up to three times. Superseded objects are deleted while one selected fallback remains visible. See [thumbnail rendering](thumbnail-rendering.md) for policy, measurements, costs and alternatives. Thumbnails use immutable R2 URLs. Small viewport previews are fetched in groups of up to sixteen immutable thumbnail names, with four batches in flight. A preview keeps its group while it stays admitted, so a pan requests only the previews it newly admits; newly admitted names are sorted before grouping, so the opening view's keys stay stable. Each response reads at most eight R2 objects concurrently and includes at most 1 MiB of image bytes; missing, over-budget or undecodable images fall back to their individual URLs. Batch previews decode to bitmaps before their first paint, and the cache closes a bitmap as soon as it evicts it. Groups and prefetched encoded data are bounded by the canvas's admitted viewport working set and released on navigation or disposal. Larger previews use a separate single-batch loader with a 12 Mi decoded-pixel budget and two-image decode limit. Original uploads keep native image loading and HTTP caching.

The asset routes cache successful immutable images and complete preview batches at the edge and preserve their sandbox headers. New batches reuse cached individual images before reading R2; successful R2 reads populate both caches. Individual asset queries normalize to the R2 path; versioned batch keys sort and deduplicate the exact revisioned names. Partial or missing previews are not cached. Agent-created images without a supplied preview enter the rendering queue, producing a preview up to 400px wide / 1600px tall while retaining the original for close viewing. Browser uploads can supply their own preview. Without Browser Rendering, unpreviewed images use boxes at low zoom and the original at close zoom.

A component in a catalog section on the marked Design System page is a **catalog specimen** (component sections on feature pages, which often hold whole screens as components, keep single previews, and so does a family whose cells would be wider than 2400px): one row of cells, each the instance on its theme's background at the component's own width, for every compared theme (Dark and Light when the token CSS declares one as the alternative to its default) times every value of the first prop that lists its values (`{{size|md|sm,md,lg}}`) among the props every member of the family lists. A second such prop, typically `{{state|rest|rest,hover,pressed}}`, repeats that row of cells once per value of the member's own list, labelled inside the first cell of each theme; a fixed-height member keeps one row. A member without that second prop, outside a `Family/Row/Column` table, gets a row per interaction state its Tailwind variants style (`inferredStates` in `shared/component-states.ts`): default, hover, focus, pressed, the on-state (checked, selected or on, with its hover, focus and disabled looks), invalid and disabled, leaving any state a listed prop names to that prop. Each row's instance carries `data-sp-state`; the document then overrides the pseudo-class variants (`hover`, `focus*`, `active`, `checked`, `disabled`, `invalid`) to also match inside it, and the component script sets the attribute each `aria-*` or `data-*` state variant tests on the element, its `group` ancestor or its `peer` sibling, and checks or disables native controls. Authored examples sit under each theme's cells. `screenshot_nodes` adds a legend naming each cell and row, so an agent can read the image. The FileRoom derives each member's cells from its family in `refreshSpecimens` (`familySpecimens` in `shared/catalog-specimens.ts`): one column list and one cell width, the widest member's, shared by the whole family, stored in the `specimen` column and node metadata. A member whose cells change, including because a sibling widened them or the tokens' themes changed, gets a new revision. The node lays out and renders at the cells' total width; the specimen rules between its own cells, and the canvas draws the family's box, theme and value headers and row names. A family whose names are all `Family/Row/Column` keeps its table of nodes and only gains theme cells. A component's description is its usage note, which the catalog shows by the family name; small families share a catalog row and are named above their block. Elsewhere, component nodes show only their real default instance on the file's background, laid out at the node's full width as a frame of that width lays it out, with 12px above and below and no caption; MCP reports the tag, props and slot support. The canvas marks a component with its purple `◆` label and a purple edge, drawn outside the preview so screenshots stay clean. Automatic specimens fit their content. An auto-height frame or component renders first in an 800px viewport, then in a viewport fitted to its measured height until the content settles, which is the viewport its live canvas iframe has; `position: fixed`, sticky bottoms and viewport units therefore land in the same place in previews, `screenshot_nodes` and the live canvas. Content that keeps growing with its viewport keeps the 800px layout. Token sheets show a responsive catalog on the same surface, including resolved values for declared named themes. Agents group related variants using ordinary sections. The shared layout function supplies geometry to the canvas, screenshots, and agent tools.

Known limitations: the initial sync still includes geometry for the whole file, including other pages; HTML and image loading are lazy. Canvas-layer nodes paint beneath DOM-layer nodes, so overlapping nodes of very different on-screen sizes can stack incorrectly. Zoomed-out edits appear after the replacement thumbnail is ready. Generating new previews is separate from opening an existing file with previews ready.

Touch navigation uses one finger to pan, two to pinch, and a double-tap to fit a design. Native non-passive touch and Safari gesture handlers keep canvas gestures from becoming page gestures, including when a finger leaves the surface. The editor contains document overscroll; workspace pages and menu scrolling retain their browser behavior. Navbar marks use a tightly framed transparent SVG, separate from the tile used for the favicon. Responsive layouts retain the same Mira component sizes and padding; mobile changes rearrange controls and constrain widths, rather than enlarging buttons, tabs, inputs, or menus.

The editor is a shell around the canvas sheet. The sheet is the camera's viewport: it is inset from the
window and narrows when the comments column opens, and every gesture measures its own rect, so a resize only
re-applies the camera constraints (an open thread re-centres on its pin). Toolbars sit in notches carved into the
sheet's edge. The pages popover lists every page and, for the current page, its sections with the screens of open
sections; choosing a screen selects and fits it, as a link to it would. Its search narrows the list to pages whose name, description or a section
name holds every word typed (`src/search.ts`), and names the matching sections; Enter opens the first match.

The fitted overview is the minimum zoom. Panning is free on both axes at every zoom,
the overview included, so any part of a design can be centered and titles can be moved
clear of floating controls. Fit restores the content overview and its margins, and so
does a view saved further out than the current overview. A trackpad pinch anywhere in
the editor zooms the canvas or does nothing; it never zooms the browser page.
Hide UI (File menu, or ⌘\) removes the notches, toolbars and comments column until
Show UI; starting or opening a comment also brings them back.
All camera writes, including mouse/trackpad, touch, keyboard, animated focus and restored views,
use the same constraints. Bounds update with live layout and viewport changes;
visible comment pins also contribute so detached feedback remains reachable.
Empty pages fit a virtual 800×600 area until content arrives. Page changes cancel
pending camera animation and persistence work.

File URLs and anonymous view links include `?page=<page-id>` and one `node=<node-id>`
parameter per selected node. Explicit links override the recipient's remembered
page and fit the linked selection after the initial room snapshot, even when a
camera was saved locally. Selecting nodes replaces the current history entry
without moving the camera; switching pages adds an entry. A marquee drag shows
its selection on the canvas and in the selection toolbar as it grows, and writes
the URL once, on release or lost pointer capture, because browsers throttle history
writes; peers and agents see the result then.
Back and Forward restore the linked page and selection. Deleted targets fall
back to an existing page, and selection is always limited to nodes on that page.
Links without a target retain the remembered-page behavior.

## Local Chat

The editor saves the member's message through the comment routes, then posts
the file, page, thread revision, provider, optional model and effort, and target
revisions to `/api/agent/chat`.
A page conversation stores `unpinned: true` in the anchor JSON and contributes
no pin to navigation bounds. Old anchors remain pinned. History and replies
use the same member-only broadcasts as comments.

The Vite dev and preview middleware accepts JSON from the same HTTP origin
on the loopback socket. It rejects forwarded requests. Keep the port private.
The Worker route `/api/files/:id/local-agent` runs behind both guards, requires
the numeric loopback host and a local agent header, and refuses Origin and
Sec-Fetch-Site headers. Local processes on the machine are trusted.

Inspect opens a separate, scripts-only sandbox for one selected frame. Only
the inspection bridge, Tailwind and component renderer receive a script nonce.
The projection marks authored elements by source offset. The parent checks
the sending window, channel and offset. A pick adds an element target to Chat.
The local agent requires the file editor referrer and maps that target again
against the revision it reads from the Worker. It accepts plain text, text
colour and padding from either the visual controls or a structured ACP reply.
A simple slot or text prop can change on an instance. Shared definitions and
generated interiors stay read-only. Apply uses the local agent directly and
saves the same restorable Chat version as a provider edit.

Both Chat and `/api/agent/options` require the local file editor referrer.
The options route checks file access without reading design content. Opening **Model & effort**
requests the adapter’s `session/options` or uses a temporary non-persistent
session to preview a model change. The bridge returns only model and reasoning
effort names and values. It validates choices against the actual session, sets
the model first, then validates effort against the updated list. It accepts
only `model`, Codex’s `reasoning_effort` and Claude’s `effort` config IDs.
The adapter supplies defaults. Each saved reply updates the conversation’s
last provider and that provider’s choices in the comment summary.

FileRoom stores one private binding per thread and provider in SQLite metadata.
The Worker validates the file, page, thread and revision before taking the binding.
Only a committed reply with no held draft restores it. A stopped, failed or stale
turn can therefore leave a local CLI transcript but cannot resume that partial
work. Deleting a reply, thread or its page removes the affected bindings. The
agent may retain source, drafts and previously sent references, even after deletion.
The bridge never lists CLI sessions. Binding details stay out of the browser,
the design prompt and the comment broadcasts.

The bridge launches a bounded process per request. It checks for a single active
login and compares a digest scoped to the file, thread, provider, login details
and local login file metadata. It never reads the login file contents. A refresh
can invalidate a binding. When supported it uses `session/resume`, or `session/load`
and ignores replay. Only text from the active session during a prompt is a reply.
A missing binding or unavailable resume starts a fresh session with recent file
history. An unverified login or unsupported resume uses a non-persistent session.
Chat reports these fallbacks. Each turn gives the agent current Sharpner context
and uses the same session for its optional visual repair.

The temporary working directory is recreated at the same path for a resumed
session. Each session gets an empty server list. The bridge reads Codex's
configured server list to disable those entries for this turn. It requests
read-only Codex and disables shell tools.
Claude Code receives an empty tool list and strict server configuration.
The ACP client grants no permissions. The CLI handles sign-in. No Sharpner
MCP calls carry the chat, designs or edits.

The provider receives up to 16 messages, up to 20 targeted sources, tokens,
referenced components and file memory. The serialized design context is capped at
200,000 characters. Up to three selected references travel in separate ACP blocks.
The local server reads them from the file's D1 records after checking the editor
referrer. The same selection accompanies a repair. Reference images and renderer
definitions stay out of the text prompt and the stored conversation.
The bridge accepts a reply, ordered exact replacements and up to six new frames.
It binds replacements to target indices and generates new frame IDs on the Worker.
FileRoom checks the conversation, context and target revisions inside the same transaction
that writes the agent reply and edits. The normal sync updates all open canvases.
A stop before submission discards partial output. A committed turn stays saved.

### Voice

The loopback middleware accepts one capture at a time at `/api/agent/voice`.
It starts an ephemeral Codex app-server process with isolated tools and accepts
only the matching thread's final user transcript after receiving audio. The
browser gets a capture ID and a transcript or a sanitized error. On disconnect
or timeout the relay shuts down the process. Browser recognition is an explicit
fallback when isolated realtime cannot start. Both paths use the typed Chat
submission flow. Playback uses browser speech synthesis after FileRoom accepts
the reply, including a failed visual check when the draft was held back.

### Explore layouts

`src/ExploreLayouts.tsx` posts to the same local middleware at
`/api/agent/layouts`. Every action also requires a matching file page.
`explore` carries a Chat request with zero or one frame target. The agent
receives the same context and selected references once. It returns two or three
complete sources with distinct layout names and tradeoffs. New frames share
one viewport. Existing frames retain their identity and viewport.

`tools/agent/layouts.ts` renders the options and any original together in the
offline Chromium sandbox. It compares visible words without regard to order,
checks for distinct container structures and screenshots, and applies the same
visual regression rules as Chat. These checks cannot prove semantic equivalence.
Unusable sets fail before selection without an automatic repair. Only static
JPEG previews and descriptive metadata reach the browser.

The local process holds up to eight sets for ten minutes. A file ID and a
random single-use ID identify a set. `cancel` discards it. `choose` also
takes a zero-based index. It reads the original turn again, checks for changed
references and context, then submits only the stored answer to the ordinary
revision-checked FileRoom write and version capture. The member saves any
layout preference separately in Memory.

### Prototype flow and implementation notes

The local editor saves one flow per file through `worker/flow-routes.ts`.
FileRoom checks the flow revision and the frame revisions before saving.
The player in `src/flow/FlowPlayer.tsx` supplies the transition buttons and
keeps input values in memory during playback. It and Inspect subscribe to
document changes through `src/use-frame-document.ts`. Each tool pins the
frame and only the component definitions it needs, independently of the
visible canvas. Both wait for current sources before opening a document.

`worker/notes-routes.ts` accepts selected frame revisions or a saved flow
revision from the local file editor. `worker/implementation-notes.ts`
checks approvals, marks changes since approval and collects current HTML,
dependencies, page rules and state links. It omits conversations and reference
attachments. The editor adds width checks for matching revisions from this
session. `src/ImplementationNotes.tsx` offers the result as Markdown or JSON
and disables downloads when the snapshot becomes stale.

### File memory

Local Chat stores explicit rules in the file's SQLite metadata. Opening Memory
previews context for the current page, targets and draft. Each turn rebuilds it
before selecting an ACP adapter. It includes file and library Brand, resolved
tokens and components, a ranked catalog even for empty HTML, and at most two
approved, unchanged frames from this file outside the targets. Examples include
up to 6,000 source characters each. The catalog favors names and usage notes
matching the request, page and rules, plus tags in the examples. Optional
definitions and examples use the space left after target sources and their
dependencies. Only the original targets have editable indices. The renderer
continues to use `scopeDesign`.

**Read contract.** Call `await room.memory()` on the authorized FileRoom, or
`GET /api/files/:id/memory` from local Sharpner, for `MemorySnapshot` in
`shared/memory.ts`. It returns `{ version: 1, revision, preferences, declined? }`.
For notes, QA or Chat, use `effectivePreferences(snapshot, pageId)`. It selects
active rules. Explicit member rules take priority over Design DNA. Within
each origin, page rules override file defaults for the same topic.
A missing token, component or page, or a changed or removed source frame,
makes a rule stale. Check `status` and `staleReason` when showing all rules.
Chat sends only effective rules in `context.memory.preferences`. One-time
exceptions in messages never write memory.

Each preference has an ID, a typed `rule`, a nullable `pageId` (null means file),
an `origin` (member or reviewed design-dna suggestion), an optional short
`reason`, and an optional frame in `source` (null or ID, name and revision).
`rowHeight`, `gap`, `textSize` and `cornerRadius` are integer pixels.
`accentColor` is six-digit hex with a leading #. Density, layout and loading state have
fixed choices. Primary action uses a component tag. Fonts, primary color, radius and
spacing use CSS token names, including the leading dashes.

**Local member API.** POST to the same URL with `MemoryQuery` for a read-only
`MemoryPreview`. PATCH with `MemoryChange` to save a reviewed choice, for example
`{"version":1,"revision":7,"action":"save","origin":"member","rule":{"key":"rowHeight","value":36},"pageId":null,"source":null}`.
Add `id` to edit, or send version, revision, `action: "forget"` and ID to remove
a rule. A source input takes only `{ id, rev }`. The response is the new snapshot.
Malformed changes or duplicate keys in one scope return 400, unavailable files
404 and stale writes 409. Reload and review before retrying. FileRoom checks the
revision in the write transaction. Canvas changes, approvals, library refreshes
and memory writes can invalidate it. No rule data is broadcast to view links.

### Design DNA

`src/DesignDNA.tsx` requests `review: true` on the local Memory preview.
Only then does `worker/design-dna.ts` sample default tokens (up to 64,000
CSS characters), component tags and excerpts of up to 8,192 characters per
frame. The sample includes up to eight unchanged approved frames from recent
approvals and Chat targets, plus up to eight drafts in scope. Each frame has
one vote per topic. A majority wins, with at least two votes for drafts.
Declared definitions take priority over approved frames, then drafts.
`src/screenshot-dna.ts` estimates color and repeated bands in a selected
reference locally. No image enters Memory or the design prompt.

PATCH `save` accepts optional `evidence` from a suggestion. The design system
revision, source frame revisions and approvals, or the continued presence
of the immutable screenshot ID in this file determine freshness. A system
change conservatively invalidates all rules based on system evidence.
PATCH `decline` and `restore` take a typed rule, version and revision.
At most 64 declined rules are stored in the file. Neither declines nor
evidence identifiers enter the provider context. Deleting a reference
invalidates in-flight Chat context.

## Identity and access

The collaboration notch displays a compact avatar stack for connected members, grouped
by member across tabs. Its people list shows their open pages. Disconnecting
clears stale peers until the socket reconnects; agent edit activity is separate.
Everyone is the built-in member, so the stack shows one person however many are connected.
Presence messages supply geometry only.

Comments live in the file's SQLite Durable Object. Initial sync sends thread
summaries and pin metadata; full messages load only when opening a thread.
HTTP routes and MCP tools write through the same transactional
room methods, then broadcast versioned summaries to members. Late HTTP responses
cannot undo newer realtime state or resurrect deleted threads. Node-relative
anchors follow computed layout; node deletion detaches feedback at its previous
position, and page deletion removes its threads. Comment writes do not invalidate
sources, layout caches, thumbnails, or design libraries. Public viewers receive
neither comment summaries nor conversations.

Mentions: a message stores the members it tags as `mentions`, after the route keeps only current members of the
file's workspace (`worker/notifications.ts`). Once the comment is saved, each tagged member gets a row in D1's
`notifications` table, written after the response so the comment never waits on it. That row is the member's inbox
across files. A failed notification is logged and never fails the comment, because a retry would post the comment twice. The bell
(`src/Notifications.tsx`) polls `/api/notifications` each minute while visible. Its links open
`/f/<file>?page=…&comment=<thread>`, and opening a thread marks that thread's notifications read. Agents tag members
with the `mentions` argument of `add_comment` and `reply_to_comment`, using ids from `get_app_state`.

Deleting: a member deletes a comment or reply they wrote, or one their agent wrote; a workspace owner deletes any
(`mayDeleteMessage` and `mayDeleteThread` in `shared/comments.ts`). Deleting a thread's first message deletes the
thread and its replies. `DELETE /api/files/:id/comments/:threadId` and `…/messages/:messageId` check the rule, and the
FileRoom checks it again inside its transaction. A deleted thread is broadcast as `deleted`, so pins and lists drop it
for every member; a deleted reply is broadcast as the thread's next revision. The mention notifications the deleted
messages sent are removed with them (`forgetMentions`, by `message_id`). Agents have no delete tool: the MCP catalog
is at its size budget, and a member can delete their agent's comments from the panel.

Design dates and approvals: every node records `created_at` when it is made and `changed_at` when what it renders
changes, from its own source, size or src, or from the design system it uses (`invalidate`). Renderer migrations
bump `rev` but leave `changed_at`, so a fix to Sharpner's rendering never reads as a design change. Nodes made
before dates were recorded have none. Approvals sit in the room's `approvals` table, one row per frame, and reach
members through init and `approvals` messages; public viewers receive neither. Members approve through
`PATCH /api/files/:id/nodes/:nodeId/approval` and agents through the `approved` field of `update_nodes`, both via `FileRoom.approve`. Approval is not a canvas
edit, so it bypasses `apply`; `update_nodes` approves after applying the call's edits. A frame
whose `changed_at` is later than its approval shows as changed since approval (`shared/approvals.ts`); the record
stays until someone approves it again or withdraws it. Deleting the frame deletes its approval.

The comment panel floats over the desktop canvas. On mobile, its actual height
reserves canvas space so focused pins use the visible preview area. Closing the
panel or switching threads preserves unfinished text during the editor session; closing also returns
keyboard focus to the comments control. Closing releases the message list.
The panel keeps one conversation and checks its revision when reopened. Only
the composer subscribes to draft changes. Tagging a teammate loads the member
list on demand. The workspace and editor share the notification poll deadline.
While the tab is hidden there is no poll timer.

There is no sign-in ([decision](adr/0003-no-sign-in.md)). Every `/api` request and every MCP call acts as the built-in
member of `worker/member.ts`, who owns the one workspace; migration `0007` seeds the same rows. The membership and
ownership checks in the routes stay, and that member passes them. Files of any other workspace in the database do not show.

`worker/guard.ts` is the only protection. It answers only to `localhost`, `127.0.0.1`, `[::1]` and the names in
`ALLOWED_HOSTS`, and refuses `/api` and `/mcp` requests whose `Origin` names another host, including the `null` origin of a
sandboxed design. `vite.config.ts` reads `ALLOWED_HOSTS` when it starts or builds, from the environment or else from the `vars` in
`wrangler.jsonc`, and passes it, in lower case, to both Vite's own host check and the Worker. A proxy in front must pass the
original `Host` on. The app listens on `127.0.0.1:5199`. Static files are served without the guard; they hold no designs.

View links use a random 256-bit capability in `/s/:token`, enabled or revoked from file options. Migration `0003` adds the per-file share token. Member sockets accept presence and source reads; the canvas is view only in the browser, and a stray edit message is refused with a fresh `init`. Agents change the canvas through local Chat or MCP. Anonymous viewer sockets accept source reads only, omit member identities and presence, and recheck token access on connection and source requests. Revocation fences upgrades already in flight as well as closing accepted sockets. Anyone holding an enabled link can view the file's design content and inherited design system. A link limits what the interface shows, not who gets in: its holder can also open the app itself.

## Decisions

- [HTML-native design systems](adr/0001-html-native-design-system.md)
- [No sign-in](adr/0003-no-sign-in.md)
