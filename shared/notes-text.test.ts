import { expect, it } from "vitest";
import { notesText } from "./notes-text";

it("keeps design tokens and removes pasted credentials, view links and inline reference bytes", () => {
  const clean = notesText(`<button style="color:var(--color-action)">Save</button>`);
  const sensitive = notesText(`<img src="data:image/jpeg;base64,private">
    <input value="private" type="password">
    Authorization: Bearer private-token
    https://private@example.test/?api_key=private
    /s/${"x".repeat(43)}
    {"accessToken":"private","client_secret": "private"}
    -----BEGIN PRIVATE KEY-----private-----END PRIVATE KEY-----`);

  expect(clean).toContain('style="color:var(--color-action)"');
  expect(sensitive).not.toMatch(/private|xxxx/i);
});
