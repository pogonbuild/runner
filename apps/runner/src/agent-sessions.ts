import { join } from "node:path";
import {
  type ClaudeTranscript,
  type ListClaudeSessions,
  maxClaudeSessions,
  type ReadClaudeSession,
  type RunnerMessage,
  type SessionSource,
} from "@pogon/protocol";
import { Effect, type FileSystem, type Path, Queue } from "effect";
import {
  type Cached,
  type Checkout,
  claudeProjects,
  linkCheckout,
  listSessions,
  type Placing,
  type PlaceMemo,
  readSession,
} from "./claude-sessions";
import {
  codexHome,
  listCodexSessions,
  readCodexSession,
} from "./codex-sessions";
import type { RepoLink } from "./config";
import { harnessOff, settingHome } from "./harness/settings";

export type SessionHomes = {
  readonly claude: string | null;
  readonly codex: string | null;
};

export function sessionHomes(
  env: NodeJS.ProcessEnv = process.env,
): SessionHomes {
  const claude = settingHome("claude");
  return {
    claude: harnessOff("claude")
      ? null
      : claude
        ? join(claude, "projects")
        : claudeProjects(env),
    codex: harnessOff("codex")
      ? null
      : (settingHome("codex") ?? codexHome(env)),
  };
}

type Caches = Record<SessionSource, Map<string, Cached>>;

export async function listAgentSessions(
  options: Placing & { homes: SessionHomes; now: number; caches: Caches },
) {
  const [claude, codex] = await Promise.all([
    options.homes.claude
      ? listSessions({
          ...options,
          root: options.homes.claude,
          cache: options.caches.claude,
        })
      : [],
    options.homes.codex
      ? listCodexSessions({
          ...options,
          home: options.homes.codex,
          cache: options.caches.codex,
        })
      : [],
  ]);
  const all = [...claude, ...codex].sort(
    (a, b) => b.lastActivity - a.lastActivity || a.id.localeCompare(b.id),
  );
  return {
    sessions: all.slice(0, maxClaudeSessions),
    truncated: all.length > maxClaudeSessions,
  };
}

export async function readAgentSession(
  options: Placing & { homes: SessionHomes; sessionId: string },
): Promise<{ transcript: ClaudeTranscript; checkout: Checkout }> {
  const found =
    (options.homes.claude
      ? await readSession({ ...options, root: options.homes.claude })
      : null) ??
    (options.homes.codex
      ? await readCodexSession({ ...options, home: options.homes.codex })
      : null);
  if (!found) throw new Error("That session isn't on this Mac anymore.");
  return found;
}

type SessionRequest = ListClaudeSessions | ReadClaudeSession;

type Services = FileSystem.FileSystem | Path.Path;

export const makeAgentSessions = Effect.fnUntraced(function* (options: {
  readonly outbox: Queue.Queue<RunnerMessage>;
  readonly links: Effect.Effect<ReadonlyArray<RepoLink>, never, Services>;
  readonly homes?: () => SessionHomes;
}) {
  const services = yield* Effect.context<Services>();
  const homes = options.homes ?? (() => sessionHomes());
  const caches: Caches = { claude: new Map(), codex: new Map() };
  const places: PlaceMemo = new Map();
  const reply = (message: RunnerMessage) =>
    Queue.offer(options.outbox, message);
  const failure = (error: unknown) =>
    error instanceof Error && error.message
      ? error.message
      : "Pogon couldn't read your Claude Code and Codex sessions.";

  const answer = (message: SessionRequest) =>
    Effect.gen(function* () {
      const links = yield* options.links;
      if (message._tag === "ListClaudeSessions") {
        const listed = yield* Effect.tryPromise({
          try: () =>
            listAgentSessions({
              homes: homes(),
              links,
              now: Date.now(),
              caches,
              places,
            }),
          catch: failure,
        }).pipe(Effect.catch((error) => Effect.succeed({ error })));
        yield* reply({
          _tag: "ClaudeSessionsListed",
          requestId: message.requestId,
          sessions: "sessions" in listed ? listed.sessions : [],
          ...("sessions" in listed && listed.truncated
            ? { truncated: true }
            : {}),
          ...("error" in listed ? { error: listed.error } : {}),
        });
        return;
      }
      const read = yield* Effect.tryPromise({
        try: () =>
          readAgentSession({
            homes: homes(),
            links,
            places,
            sessionId: message.sessionId,
          }),
        catch: failure,
      }).pipe(Effect.catch((error) => Effect.succeed({ error })));
      if ("checkout" in read) yield* linkCheckout(read.checkout, links);
      yield* reply({
        _tag: "ClaudeSessionRead",
        requestId: message.requestId,
        ...("transcript" in read
          ? { transcript: read.transcript }
          : { error: read.error }),
      });
    });

  const handle = (message: SessionRequest) =>
    Effect.forkDetach(
      answer(message).pipe(Effect.provideContext(services)),
    ).pipe(Effect.asVoid);

  return { handle };
});

export const refuseAgentSessions =
  (outbox: Queue.Queue<RunnerMessage>) => (message: SessionRequest) => {
    const error =
      "Claude Code and Codex sessions are only imported from your Mac.";
    return Queue.offer(
      outbox,
      message._tag === "ListClaudeSessions"
        ? {
            _tag: "ClaudeSessionsListed",
            requestId: message.requestId,
            sessions: [],
            error,
          }
        : { _tag: "ClaudeSessionRead", requestId: message.requestId, error },
    ).pipe(Effect.asVoid);
  };
