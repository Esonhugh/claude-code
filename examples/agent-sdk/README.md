# Agent SDK examples

Drive this fork with the official Claude Agent SDK and turn on fork-only features. Because `@esonhugh/claude-code` uses its own `2.1.2xx`/`2.1.30x` release numbers (`v2.1.301` aligns with official CLI `2.1.352`, `v2.1.302` on `dev` aligns through `2.1.358` / Python `0.2.205`, and `v2.1.300` aligns with `2.1.329`–`2.1.332`), **pin the matching official SDK version** rather than installing unpinned `@latest` or `0.3.301` — see the version matrix in [docs/features/agent-sdk.md](../../docs/features/agent-sdk.md).

```sh
# v2.1.301 (latest tagged release)
bun add --exact @anthropic-ai/claude-agent-sdk@0.3.352   # Python: pip install claude-agent-sdk==0.2.189

# v2.1.302 (upcoming, dev)
bun add --exact @anthropic-ai/claude-agent-sdk@0.3.358   # Python: pip install claude-agent-sdk==0.2.205

CLAUDE_FORK_BIN=/path/to/built-claude bun basic.mjs
```

| File | Shows |
| --- | --- |
| `basic.mjs` | Minimal query against the fork binary |
| `openai-provider.mjs`, `openai_provider.py` | OpenAI provider (`env`) + Daybreak blue (`settings`); needs `OPENAI_API_KEY` or `~/.codex/auth.json` |
| `fork-settings.mjs` | SQLite memory and Workflow via `settings`, checked from the init tool list |
| `mods-plugin.mjs`, `hello-mod/` | Load a mod via `plugins`; it denies Read on `.env` |
