import { type Duration, Effect, Exit, Option } from "effect";
import type { ChildProcess } from "effect/process";
import type { Session } from "./claude-session";

export const claudeStopGrace: Duration.Input = "1500 millis";
export const interruptGrace: Duration.Input = "2 seconds";

export type StopTarget = {
  readonly session: Pick<Session, "send" | "close" | "isOpen">;
  readonly handle: {
    readonly exitCode: Effect.Effect<unknown, unknown>;
    readonly kill: (
      options?: ChildProcess.KillOptions,
    ) => Effect.Effect<void, unknown>;
  };
  readonly live: () => ReadonlyArray<string>;
  readonly grace?: Duration.Input;
  readonly killGrace?: Duration.Input;
};

export const stopClaude = (target: StopTarget) =>
  Effect.gen(function* () {
    if (target.session.isOpen()) {
      yield* target.session.send({ subtype: "interrupt" });
      for (const id of target.live()) {
        yield* target.session.send({ subtype: "stop_task", task_id: id });
      }
      yield* target.session.close;
      const exited = yield* target.handle.exitCode.pipe(
        Effect.ignore,
        Effect.timeoutOption(target.grace ?? interruptGrace),
      );
      if (Option.isSome(exited)) return "interrupted" as const;
    }
    yield* target.handle
      .kill({
        killSignal: "SIGINT",
        forceKillAfter: target.killGrace ?? claudeStopGrace,
      })
      .pipe(Effect.ignore);
    return "killed" as const;
  });

export const stopOnInterrupt = (target: StopTarget) =>
  Effect.addFinalizer((exit) =>
    Exit.hasInterrupts(exit)
      ? stopClaude(target).pipe(Effect.asVoid)
      : Effect.void,
  );
