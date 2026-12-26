// Prints the headers the login in front of a remote board wants, as JSON: Codex's http_headers_helper
// and Claude Code's headersHelper run it, so the key stays in agent.env.
import { loginHeaders } from "./connection.ts";

console.log(JSON.stringify(loginHeaders()));
