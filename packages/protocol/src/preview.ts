import { Schema } from "effect";

export const previewFeature = "preview";
export const maxPreviewOutput = 16_000;
export const maxPreviewUrls = 6;

export const PreviewStatus = Schema.Literals([
  "starting",
  "running",
  "stopped",
  "failed",
]);
export type PreviewStatus = typeof PreviewStatus.Type;

export const Preview = Schema.Struct({
  id: Schema.String,
  status: PreviewStatus,
  startedAt: Schema.Number,
  source: Schema.optional(Schema.Literals(["pogon", "claude"])),
  by: Schema.optional(Schema.String),
  repo: Schema.optional(Schema.String),
  command: Schema.optional(Schema.String),
  urls: Schema.Array(Schema.String),
  unframed: Schema.optional(
    Schema.Array(
      Schema.Struct({
        origin: Schema.String,
        redirect: Schema.optional(Schema.String),
      }),
    ),
  ),
  output: Schema.String,
  truncated: Schema.optional(Schema.Boolean),
  exitCode: Schema.optional(Schema.Int),
  error: Schema.optional(Schema.String),
});
export type Preview = typeof Preview.Type;

export const TaskPreviewState = Schema.Struct({
  taskId: Schema.String,
  preview: Preview,
});
export type TaskPreviewState = typeof TaskPreviewState.Type;

export const StartPreview = Schema.TaggedStruct("StartPreview", {
  taskId: Schema.String,
  previewId: Schema.String,
  repos: Schema.Array(Schema.String),
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
export type StartPreview = typeof StartPreview.Type;

export const StopPreview = Schema.TaggedStruct("StopPreview", {
  taskId: Schema.String,
  previewId: Schema.String,
});
export type StopPreview = typeof StopPreview.Type;

export const TaskPreview = Schema.TaggedStruct("TaskPreview", {
  taskId: Schema.String,
  preview: Preview,
});
export type TaskPreview = typeof TaskPreview.Type;

export const TaskPreviewChanged = Schema.TaggedStruct("TaskPreviewChanged", {
  taskId: Schema.String,
  preview: Schema.NullOr(Preview),
});
export type TaskPreviewChanged = typeof TaskPreviewChanged.Type;

export function previewLive(preview: Preview | null | undefined) {
  return preview?.status === "starting" || preview?.status === "running";
}
