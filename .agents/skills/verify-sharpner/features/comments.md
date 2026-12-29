# Chat and comments

Local Chat saves messages in the file's existing comment threads. A member can
start from a blank page, a selection or a pin. Remote hosts retain Comments.
A share link shows neither the conversations nor the pins.

## Preconditions

Use the baseline and a synthetic file. Sending a message in local Chat runs the
selected provider on the machine hosting Sharpner. It uses that account's quota
and sends design source and recent messages. Use a provider signed in for the
test. Report skipped providers. Opening Chat alone makes no agent request.

## Drive Chat with verify.mjs

- Open a new file. Press C on the canvas or run
  `node $V ab find role button click --name "Chat" --exact`. Capture the empty
  state with `node $V capture chat before`.
- Choose Codex CLI in Agent. Run
  `node $V ab find label "Message" fill "Create a green café loyalty card titled Station Pass with eight stamps"`
  and `node $V ab find role button click --name "Send" --exact`. Check for a
  working status and Stop. Verify the reply and the rendered frame independently.
- Select the frame. Choose Claude Code in Agent and send “Rename Station Pass to
  Midnight Café and use an indigo background.” Confirm the same frame changes in
  two open member sessions. Run `node $V capture chat edited`. Reload and find the
  conversation in Chat history.
- **comments-pin**. Click Pin a chat in Zoom or Pin a chat here in Chat, then
  `node $V ab click '[data-frame="<nodeId>"]'`. Check the target beside Message.
  Send a specific title change. Check the pin on the frame and the new title.
- **comments-reply**. Send a follow-up in the same conversation. Click Stop
  while the agent is working. The member message remains. Check the old design,
  then Retry and check the new design.
- **comments-resolve**. Click Resolve. Find the conversation under Resolved in
  Chat history and use Reopen. To test a conflict, resolve from the second
  session while an edit is pending. The late answer must leave the design intact.
- Check keyboard focus on Escape, repeat at a narrow width, and open the share
  link in the viewer. Check that the design appears without Chat or pins.

## Optional MCP compatibility

For **comments-agent**, run `node $V mcp list_comments '{"fileId":"<fileId>","status":"all"}'`.
Use the ID of an open thread with
`node $V mcp reply_to_comment '{"fileId":"<fileId>","threadId":"<threadId>","body":"Reviewed."}'`.
The open conversation should show the reply without reloading. The Chat flow
above works independently of these calls.
