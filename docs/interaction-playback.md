# Interaction playback

Any frame or component can be played in place. Members select it, then click or
tap it again, press Enter, or choose **Interact** in the selection toolbar.
The second click waits out the double-click window, so a double-click on the
selection still fits it. Shared-link viewers, who cannot select, use the
**Interact** button on the design. Nothing is saved: there is no flag,
no schema change and no room operation. Interaction studies are ordinary frames
and components beside the designs they belong to.

Live previews already run authored scripts in an opaque sandbox. Playback adds
input to one of them under a stricter policy, so there is no separate opt-in.

## Lifecycle and cost

- Each editor admits one playback document, added on top of the normal live
  budget. Other live previews, posters and images keep rendering as usual. The
  camera does not move; zoom in first if the design is small on screen.
- Playback pins that one document even when panning away, so navigation does not
  discard its local state. Changing designs disposes the old document. Hiding the
  tab, changing pages, losing the connection, deleting the node, entering comment mode, or
  leaving its selection in an editable file ends playback.
- Reset recreates the initial document. Stop or Escape disposes it and returns
  keyboard focus to the canvas. The outer controls remain outside authored HTML.
  Escape is reserved for leaving playback.
- Source, size and token changes, and edits to a component the design uses,
  recreate the document rather than attempting to migrate arbitrary JavaScript
  state. An edit to a component the design does not use leaves the session
  running: the playback document embeds only the components whose tags appear in
  its HTML, including scripts and nested components (`scopeDesign` in
  `shared/component-scope.ts`). The match is textual, so a tag inside a longer
  word (`x-row` in `flex-row`) also counts. HTML that builds tag names at runtime, such as
  `` `x-${name}` `` or `"x-" + name`, embeds every component and so restarts on
  any component edit. Stale document messages are rejected by iframe window and
  per-document token.
- Clicked states, typed input and animation state never enter Room operations,
  canonical geometry or thumbnails. The iframe keeps the design's viewport;
  scrolling and transient height changes stay inside it. In particular it has
  no legacy `data-id` height-reporting channel.
- Startup gates input until the exact document acknowledges readiness. Fonts wait
  at most two seconds, with the existing 120 ms style allowance. A document that
  does not become ready within twelve seconds is disposed with a retry message.

Playback itself launches no server browser and writes no R2 objects. It uses the
member's browser and fetches one design's sources plus the existing design system.
Initial posters, later content edits,
covers and explicit agent screenshots retain the bounded server path described
in [thumbnail rendering](thumbnail-rendering.md). The browser Tailwind compiler
still initializes once in the requested playback document; sharing compiled CSS
with live documents remains a separate performance improvement.

## Document rendering and isolation

`interactionDocument` wraps the actual `frameDocument` output. It introduces a
trusted asset base, policy and small input/navigation bridge before authored
bytes, including malformed full documents. The initial doctype preserves
standards mode, and authored root/body attributes remain available. Components and
tokens use the same renderer as previews and screenshots; only the set of embedded
component definitions is narrowed to the ones the design uses.

The iframe has an opaque origin. Its sandbox allows scripts and local form
events; it does not allow same-origin access, popups, top navigation, downloads
or modal dialogs. Camera, microphone, geolocation, screen capture and clipboard
permissions are denied. The bridge validates messages by current window and
random token; arbitrary window messages cannot change the shared document.

A playback-only CSP blocks API connections, network form submissions, workers,
media and embedded resource frames/objects. It permits inline authored JavaScript,
the pinned Tailwind browser bundle, and styles/fonts/images from HTTPS or the
app's asset origin. No eval or arbitrary external JavaScript packages are enabled.
Local submit handlers and browser form validation run normally; handlers should
cancel submission when simulating a product flow. `form-action 'none'` blocks an
uncancelled submission. Ordinary anchors keep their authored handlers but cannot
navigate; local fragment links scroll within the design. Navigation attempts
request disposal rather than loading another playable document.

This is not complete network or CPU isolation. Display-resource URLs remain
network-capable, initial script self-navigation can issue a request before
disposal, and APIs outside CSP's connection model need separate controls.
Arbitrary JavaScript can also monopolize its renderer thread; a sandbox is not
a CPU quota. Live previews bound only their animation frames (see "Live preview
pacing" in [architecture](architecture.md#rendering-and-loading)); playback runs at full rate, and
a long synchronous script or a CSS animation is not paced. A dedicated preview origin and an explicit asset/dependency policy
remain hardening work before treating hostile third-party code as supported.
Normal previews and server screenshots retain their existing policies; playback
restrictions are deliberately not applied to every existing file's renderer.
See the [HTML sandbox standard](https://html.spec.whatwg.org/multipage/iframe-embed-object.html#attr-iframe-sandbox)
and [CSP form-action rules](https://www.w3.org/TR/CSP3/#directive-form-action).

## Verification

Tests cover live admission alongside other previews, pinned single playback,
policy placement, scoped replies, readiness, input gating and navigation
handling. Runtime checks use the actual editor and
synthetic designs with inputs, click state, pointer drag, scrolling, local forms
and browser animations. Verification media stays outside source control.

The larger [live canvas architecture](live-canvas-rendering.md) still needs a
bounded overview hydration policy and a faithful local bitmap handoff. Selective
playback provides an explicit, small active set without changing fast raster
opening or promising that all 300 overview frames become live.

## Prototype flow

In a local member file, open **File menu → Prototype flow**. Name the flow, choose
a start frame and add labeled transitions between frames on any page. **Save flow**
stores one definition in the file. **Play** starts at the saved start frame.
Each action button below the frame follows one transition. Branches and loops
are allowed. For example, connect List to Detail with Open, Detail to Error with
Fail and Error to Detail with Retry. Back follows the actual history, so Back
after Retry returns to Error. Reset clears history and inputs and starts again.

Flow playback uses one InteractionFrame at a time with the same sandbox,
readiness checks and navigation policy as Interact. Transitions are player
buttons. No authored message, URL or code defines an action. A visit starts a
new document and restores native text and search fields, text areas, checkboxes,
radio buttons and single selects on load when their order and identity match.
Only input and change events from the member trigger snapshots. Keep sample data
short. Snapshots cover the first 100 controls, up to 2,048 characters per value
and 16,384 serialized characters per frame. Scripts start fresh. The browser
discards the snapshots on Reset, Stop, leaving the flow, hiding the tab, losing
the room connection or a change to any referenced frame. Review changed frames
and choose **Use latest revisions** or replace missing frames before saving again.

### Read contract for export

Read `FileRoom.flow(): Flow | null` in the same synchronous room read as the
frame metadata. The local member route `GET /api/files/:id/flow` returns the
same JSON. A file with no saved flow returns `null`. A saved flow looks like this.

```json
{
  "revision": 1,
  "name": "Issue triage",
  "start": { "id": "list", "rev": 3 },
  "transitions": [
    { "from": { "id": "list", "rev": 3 }, "label": "Open", "to": { "id": "detail", "rev": 2 } }
  ]
}
```

All fields are required. The order of transitions sets button order within a
frame. Use `staleFrames(flow, nodesById)` from `shared/flow.ts` against the
same file snapshot. Report missing, non-frame or mismatched revisions as stale.
Reads preserve the saved references even after deletion. If collecting data
across asynchronous calls, recheck both the flow revision and frame revisions
before exporting. Export labels as plain text. Inputs and history are never saved.

`PUT` takes the same shape with the last read revision (zero for a new flow).
FileRoom checks that revision and every referenced frame revision atomically,
then increments the flow revision. Reopen the dialog to see another session's
changes. Invalid definitions return 400, disallowed access 403, missing files
404 and stale writes 409. Names have up to 80 characters and each of 1–32
transitions has a label of up to 48 characters, unique for its source frame.
View links have no flow route or controls.
