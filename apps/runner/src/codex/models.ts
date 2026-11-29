import { type Effort, isEffort } from "@pogon/protocol";
import { Effect, Option, Schema } from "effect";
import type { CodexRpcError, Rpc } from "./rpc";

export type CodexEffortOption = {
  readonly id: string;
  readonly effort: Effort | null;
  readonly description?: string;
};

export type CodexModel = {
  readonly id: string;
  readonly label: string;
  readonly efforts: ReadonlyArray<CodexEffortOption>;
  readonly defaultEffort: string | null;
  readonly isDefault: boolean;
};

const OptionalText = Schema.optional(Schema.NullOr(Schema.String));

const ModelWire = Schema.Struct({
  id: Schema.String,
  model: Schema.optional(Schema.String),
  displayName: OptionalText,
  hidden: Schema.optional(Schema.Boolean),
  supportedReasoningEfforts: Schema.optional(
    Schema.Array(
      Schema.Struct({
        reasoningEffort: Schema.String,
        description: OptionalText,
      }),
    ),
  ),
  defaultReasoningEffort: OptionalText,
  isDefault: Schema.optional(Schema.Boolean),
});
type ModelWire = typeof ModelWire.Type;

const ModelPage = Schema.Struct({
  data: Schema.Array(Schema.Unknown),
  nextCursor: OptionalText,
});

const decodeModel = Schema.decodeUnknownOption(ModelWire);

export const codexEffortLadder = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
] as const;

export function pogonEffort(effort: string): Effort | null {
  if (effort === "ultra") return "ultracode";
  return isEffort(effort) && effort !== "ultracode" ? effort : null;
}

export function codexEffort(
  effort: Effort,
  supported: ReadonlyArray<string> = [],
): string {
  const wanted = effort === "ultracode" ? "ultra" : effort;
  if (supported.length === 0 || supported.includes(wanted)) return wanted;
  const rank = codexEffortLadder.findIndex((step) => step === wanted);
  const lower = codexEffortLadder
    .slice(0, Math.max(0, rank))
    .toReversed()
    .find((step) => supported.includes(step));
  return lower ?? supported[0] ?? wanted;
}

export function codexModel(wire: ModelWire): CodexModel {
  const efforts = (wire.supportedReasoningEfforts ?? []).map((option) => {
    const description = option.description?.trim();
    return {
      id: option.reasoningEffort,
      effort: pogonEffort(option.reasoningEffort),
      ...(description ? { description } : {}),
    };
  });
  return {
    id: wire.id,
    label: wire.displayName?.trim() || wire.model || wire.id,
    efforts,
    defaultEffort: wire.defaultReasoningEffort ?? null,
    isDefault: wire.isDefault === true,
  };
}

export function codexModels(
  data: ReadonlyArray<unknown>,
): ReadonlyArray<CodexModel> {
  return data.flatMap((entry) => {
    const wire = Option.getOrNull(decodeModel(entry));
    return wire && !wire.hidden ? [codexModel(wire)] : [];
  });
}

const maxPages = 10;

export const listModels = (
  rpc: Rpc,
): Effect.Effect<ReadonlyArray<CodexModel>, CodexRpcError> => {
  const page = (
    cursor: string | null,
    found: ReadonlyArray<CodexModel>,
    count: number,
  ): Effect.Effect<ReadonlyArray<CodexModel>, CodexRpcError> =>
    rpc
      .call(
        "model/list",
        { includeHidden: false, ...(cursor ? { cursor } : {}) },
        ModelPage,
      )
      .pipe(
        Effect.flatMap((response) => {
          const models = [...found, ...codexModels(response.data)];
          return response.nextCursor && count + 1 < maxPages
            ? page(response.nextCursor, models, count + 1)
            : Effect.succeed(models);
        }),
      );
  return page(null, [], 0);
};
