# Pogon runner

`pogon` is the command line runner for [Pogon](https://pogon.build). It connects a Mac or Linux machine to a Pogon workspace and works tasks there with the Claude Code and Codex you already installed and signed into. When an agent needs a decision, the runner sends it to your Pogon queue and carries on once you answer.

## Install

```sh
curl -fsSL https://pogon.build/install | sh
pogon login
```

The script is `apps/web/public/install.sh`. It installs to `~/.pogon/bin`, checks the download's checksum, and needs no sudo.

## What it does and doesn't do

- It drives the unmodified `claude` CLI and `codex app-server`. It never reads, stores or forwards their credentials or OAuth tokens, and never routes requests through them.
- It only opens outbound connections and never listens on a public port. Claude's browser debugging port stays on 127.0.0.1.
- It talks to Pogon only through the schemas in `packages/protocol`, and decodes every message at the boundary.

## Layout

- `apps/runner`: the CLI, written in [Effect](https://effect.website) and compiled with `bun build --compile`.
- `packages/protocol`: the Effect Schema messages shared by the runner and Pogon.
- `packages/config`: the TypeScript presets.
- `apps/web/public/install.sh`: the install script served at pogon.build/install.

## Develop

Needs Node 24, pnpm 10 and Bun 1.4.

```sh
pnpm install
pnpm test
pnpm typecheck
pnpm lint
pnpm build
```

`pnpm build` writes a single binary to `apps/runner/dist/pogon`. Run it from source with `pnpm --filter @pogon/runner start`.

## License

Apache-2.0. See `LICENSE` and `NOTICE`. Parts of the runner are adapted from [T3 Code](https://github.com/pingdotgg/t3code) and keep its MIT notice, in `THIRD_PARTY_NOTICES.md` and at the top of every build we ship.
