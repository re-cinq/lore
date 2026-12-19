# Agent Instructions

## Task Tracking
- Call `lore_ready_tasks` (MCP) at the start of every session to see unblocked work
- Call `lore_claim_task` (MCP) before starting any task
- Call `lore_complete_task` (MCP) when a task is complete
- Never work on a task already claimed by someone else

## Context
- Org and team context are loaded automatically via Lore MCP
- If the Lore tools are missing or old, run: `npx -y @re-cinq/lore-mcp@latest setup` (Node 22 or newer), then restart Claude Code

## Workflow
- For new features: use `/lore-feature`
- For PR descriptions: use `/lore-pr`
- For task delegation: put a `priority:*` label on a ticket; the implementation loop picks it up
