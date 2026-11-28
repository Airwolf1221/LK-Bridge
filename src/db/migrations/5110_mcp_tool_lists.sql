-- R4 B3: the tools version each MCP connection was given at its last tools/list (src/mcp/tools-version.ts). A deploy
-- restarts the bridge, and a list given before it is exactly the stale case (live, ChatGPT kept a stale list until it
-- was told to refresh), so it is kept here rather than in memory. `who` is the connection's principal (or
-- `anonymous:<client id>`); `version` the short hash of the tools it was shown. Written only when it changes; at most
-- 2,000 rows (the oldest listed are forgotten first). No secret, no tool argument.
CREATE TABLE mcp_tool_lists (
  who        TEXT PRIMARY KEY,
  version    TEXT NOT NULL,
  tools      INTEGER NOT NULL,
  listed_at  INTEGER NOT NULL
);
