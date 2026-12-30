# Claude Code desktop (experimental)

An Electron window over the `claude web` floating multi-sheet workbench (`#schedule` with server Cron daemon, 7-tab `#customize`, collapsible `Projects` separating Coordinator projects from local folder and SSH host groups, `Recent Conversation`, right-sidebar `MCP App` & `Mods` peer tabs, and the 3-tab Settings dialog with manual batch save, 3-scope `/config` isolation under `~/.claude/desktop/`, and zero-restart in-process hot reload on save). The app starts the bundled `claude` binary as `claude web --stdio` and tunnels HTTP requests (including explicit `Content-Length` image/file uploads and HTTP `206 Partial Content` video range seeking) and WebSocket session traffic over that process's stdin and stdout, so it listens on no port. The page is served as `claude-app://app/`; session sockets go through the preload script (`window.claudeDesktop`), `BrowserView` overlays automatically hide behind portaled dialogs/menus, and remote SSH host sessions are supported directly from the StartPage and Sidebar.

## Make targets

From the repo root:

```sh
make desktop             # make build, then the installers for this platform in desktop/release/
make desktop-package     # installers from the binary already built
make desktop-start       # opens the app on that binary
make desktop-test        # bun test
make desktop-e2e         # bun run e2e; xvfb-run on Linux without a display
make clean-desktop       # removes desktop/sidecar/ and desktop/release/
```

The binary is `./built-claude`; `DESKTOP_SIDECAR=<path>` picks another.

## Run from the repo

Build the binary at the repo root first (`make build` leaves it at
`./built-claude`), then:

```sh
cd desktop
bun install
CLAUDE_DESKTOP_SIDECAR=../built-claude bun run start
```

Or copy it into `desktop/sidecar/` once and start without the variable:

```sh
bun run stage            # copies ../built-claude; pass another path to override
bun run start
```

## Package

```sh
bun run stage <path to the claude binary for this platform>
bunx electron-builder --publish never
```

Installers land in `desktop/release/`. electron-builder builds for the platform
it runs on, so each platform needs its own binary and its own run; CI does this
in `.github/workflows/desktop.yml` (PR / manual artifact checks) and publishes
the installers to GitHub Releases on `v*` tags in `.github/workflows/release.yml`.
The installers are not signed: on macOS, open the app the first time with right
click → Open.

## Tests

```sh
bun test
bun run e2e              # opens the app against the staged sidecar; xvfb-run on Linux
```
