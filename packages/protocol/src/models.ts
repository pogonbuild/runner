import { Schema } from "effect";

export const efforts = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultracode",
] as const;
export const Effort = Schema.Literals(efforts);
export type Effort = typeof Effort.Type;

export function isEffort(value: unknown): value is Effort {
  return efforts.some((effort) => effort === value);
}

export const claudeModels = [
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-fable-5-2",
  "claude-fable-5-1",
  "claude-haiku-5-5",
] as const;
export const ClaudeModel = Schema.Literals(claudeModels);
export type ClaudeModel = typeof ClaudeModel.Type;
export const defaultClaudeModel: ClaudeModel = "claude-opus-5-5";

export function isClaudeModel(value: unknown): value is ClaudeModel {
  return claudeModels.some((model) => model === value);
}
