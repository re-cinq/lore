# Changelog

All notable changes to `@re-cinq/lore-mcp` are written here. The format follows
[Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/), and the package's
version is the Lore release it ships with.

## [Unreleased]

### Added

- The package itself: the Lore MCP adapter as one bundled file, with the binary `lore-mcp`. Run with no subcommand it is the stdio MCP server Claude Code talks to, and it carries the release version and commit it was built from.
- `lore-mcp setup`, which installs Lore on a laptop: it checks Node 22 or newer, `git` and `claude`, reads the Lore API URL, copies the hook and statusline scripts to `~/.lore/bin/` and the skills to `~/.claude/skills/`, registers the server with Claude Code, merges the hooks into `~/.claude/settings.json`, and installs the VS Code extension when an editor command is on the PATH.
- `lore-mcp setup --local <checkout>`, which registers the adapter built in a Lore checkout in place of the published one.
- The launcher `~/.lore/bin/lore-mcp`, which starts the newest release at each session, starts the release npm has cached when the registry does not answer, and tries once more when another session is installing the same package.
- A refresh at start: when the adapter's version differs from the one `~/.lore/installed.json` names, it rewrites the scripts and skills it installed, each file whole, and removes the ones the new release no longer ships.
- A line at session start when npm holds a newer release than the installed one.
- A registration Claude Code refuses leaves the earlier one in place.

### Fixed

- `lore_update` no longer asks for a restart after an update that failed: it gives the updater's output and says the update failed.
