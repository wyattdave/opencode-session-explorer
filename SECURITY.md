# Security Policy

## Reporting a vulnerability

Please do **not** open a public issue for security problems.

Report privately through GitHub's private vulnerability reporting:

1. Go to <https://github.com/ypxcs/opencode-session-history/security/advisories/new>
2. Describe the issue, the impact, and steps to reproduce.

If that is unavailable, open a minimal issue that only asks for a private
contact channel — do not include exploit details.

## Scope

This plugin runs inside the OpenCode process and can read session metadata and
filesystem paths. Relevant reports include, but are not limited to:

- Reading or exposing data beyond the configured OpenCode server.
- Path handling that could escape the intended session/project directory.
- Any code path that executes untrusted input.

## Exposed surface

The server half registers two RPCs under `session-explorer`: `check` (which
reports whether paths supplied by the caller exist and are directories on the
server) and `settings` (which returns the plugin's configured options to the TUI
half). Both require API authentication, return no file contents and no directory
listings, and are strictly less information than the server's own `fs.read`,
`fs.list` and `fs.find` routes. Directory check requests are deduplicated, capped
at 1000 directories, and checked with bounded concurrency.

The Desktop GUI half (`gui/plugin.toml`, contract `1.21`) declares only the
`server-write` capability, which is required for `PATCH /api/session/{id}`
(archive/restore) and `Server.RpcAsync("session-explorer", "check", ...)`. It
does not request `process`, `network`, `workspace-write`, `terminal`, `secrets`,
or `clipboard-read`. Only UI filter preferences are stored in the plugin's
global `prefs` store; transcripts, credentials, and session caches are never
written to disk.

## Supported versions

Only the latest published version is supported. Please reproduce against the
latest release before reporting.
