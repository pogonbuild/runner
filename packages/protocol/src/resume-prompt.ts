export const continuePrompt = "Continue where you left off.";

const failedPrefix = "The last run failed";

export type AutomaticFollowUp = "continue" | "retry";

export function retryPrompt(summary?: string | null, followUp?: string | null) {
  return [
    `${failedPrefix}${summary ? `: ${summary}` : "."}`,
    followUp ? `Try again:\n\n${followUp}` : "Try again.",
  ].join("\n\n");
}

export function automaticFollowUp(
  text: string | null | undefined,
): AutomaticFollowUp | null {
  const trimmed = text?.trim() ?? "";
  if (trimmed === continuePrompt) return "continue";
  if (trimmed.startsWith(failedPrefix) && /\n\nTry again[.:]/.test(trimmed))
    return "retry";
  return null;
}

export function automaticFollowUpLabel(kind: AutomaticFollowUp) {
  return kind === "continue"
    ? "Continued where it left off"
    : "Retried after the run failed";
}
