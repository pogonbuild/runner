# Pogon runner

The `pogon` CLI that runs Pogon tasks on a developer's machine. See `README.md` for the layout.

## Tooling

- Use `vp` (Vite+) and pnpm: `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm format`.
- Import test helpers from `vite-plus/test`, not `vitest`.
- Bun is only used to compile and run the runner. Everything else runs on Node 24.

## Code

- No code comments.
- No em dashes anywhere: copy, metadata, docs or commit messages.
- The runner drives the unmodified `claude` CLI and `codex app-server` that the user installed and signed into. Never read, store or forward Claude or Codex credentials or OAuth tokens (`~/.codex/auth.json` included), and never route requests through them.
- The runner and Pogon talk only through `@pogon/protocol` schemas. Decode every message at the boundary.
- The runner only opens outbound connections. It never listens on a public port.
- Claude's browser is one Chrome per task that the runner launches (`apps/runner/src/chrome.ts`) and chrome-devtools-mcp joins with `--browserUrl`; its debugging port stays on 127.0.0.1.
- Placeholder workspaces, repos and organizations in tests use company names such as Northwind and Sundial. Placeholder people are Pogi and Lumi only.
