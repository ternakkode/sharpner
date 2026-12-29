# Connect this agent to Sharpner

Sharpner is a shared design canvas with an MCP server.
Configure the current agent's MCP client. There is no sign-in, key or other credential.

- Server name: `sharpner`
- Transport: Streamable HTTP
- MCP endpoint: `<origin>/mcp`, where `<origin>` is this document's origin

## Configure the current client

Identify the client from its tools, CLI help, or official docs.
Use its supported MCP settings. Preserve existing servers.
For a UI you cannot operate, give the member the exact fields to enter.

For Claude Code, run:

```sh
claude mcp add --transport http sharpner <origin>/mcp
```

For a client that reads JSON settings, use its documented format, for example:

```json
{ "mcpServers": { "sharpner": { "type": "http", "url": "<origin>/mcp" } } }
```

Explain any required reload or restart.

## When the agent runs on another machine

`localhost` is the agent's own machine. If Sharpner runs elsewhere, forward its port
and keep the command running. Then use `http://localhost:5199/mcp`:

```sh
ssh -L 5199:127.0.0.1:5199 <server>
```

A `403` that names `ALLOWED_HOSTS` means Sharpner does not answer to the host in the URL.
Use the forwarded port, or ask the person who runs Sharpner to add the host.

## Verify before declaring success

List the server's tools. Call `get_app_state`.
Report the files it lists, changed settings, and steps the member must complete.
Saved settings alone do not prove a connection.
Do not create or modify designs during setup.

After setup, call `read_skill()` before design edits. Follow the member's request.
Use explicit file and page IDs when agents work in parallel.
