import type {
  AskedQuestion,
  QuestionAnswer,
  QuestionOption,
} from "@pogon/protocol";

export const questionToolName = "AskUserQuestion";

export type Decision =
  | { behavior: "allow"; updatedInput: Record<string, unknown> }
  | { behavior: "deny"; message: string };

export const stoppedDecision: Decision = {
  behavior: "deny",
  message: "The task was stopped in Pogon before the person answered.",
};

export const unreadableDecision: Decision = {
  behavior: "deny",
  message:
    "Pogon could not show these questions. Ask them in your reply instead.",
};

function clip(value: string, max: number) {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function readQuestion(entry: unknown): AskedQuestion | null {
  if (!entry || typeof entry !== "object") return null;
  const item = entry as Record<string, unknown>;
  const question = text(item.question);
  if (!question) return null;
  const options: QuestionOption[] = [];
  for (const option of Array.isArray(item.options) ? item.options : []) {
    const label = text((option as { label?: unknown } | null)?.label);
    if (!label) return null;
    const description = text((option as { description?: unknown }).description);
    options.push({
      label: clip(label, 200),
      ...(description ? { description: clip(description, 1_000) } : {}),
    });
  }
  const header = text(item.header);
  return {
    ...(header ? { header: clip(header, 60) } : {}),
    question: clip(question, 2_000),
    options,
    multiSelect: item.multiSelect === true,
  };
}

export function readQuestions(
  input: Record<string, unknown>,
): AskedQuestion[] | null {
  if (!Array.isArray(input.questions) || input.questions.length === 0) {
    return null;
  }
  const questions: AskedQuestion[] = [];
  for (const entry of input.questions) {
    const question = readQuestion(entry);
    if (!question) return null;
    questions.push(question);
  }
  return questions;
}

export function answeredInput(
  input: Record<string, unknown>,
  answers: ReadonlyArray<QuestionAnswer>,
) {
  const questions = Array.isArray(input.questions) ? input.questions : [];
  const values: Record<string, string | string[]> = {};
  questions.forEach((entry, index) => {
    const item = (entry ?? {}) as Record<string, unknown>;
    const answer = answers[index];
    if (typeof item.question !== "string" || !answer) return;
    const options = Array.isArray(item.options) ? item.options : [];
    const labels = [...new Set(answer.selected)]
      .sort((a, b) => a - b)
      .flatMap((choice) => {
        const label = (options[choice] as { label?: unknown } | undefined)
          ?.label;
        return typeof label === "string" ? [label] : [];
      });
    const other = answer.other?.trim() ?? "";
    if (item.multiSelect === true) {
      const picked = other ? [...labels, other] : labels;
      if (picked.length > 0) values[item.question] = picked;
      return;
    }
    const picked = other || labels[0];
    if (picked) values[item.question] = picked;
  });
  return { ...input, answers: values };
}

export function questionDecision(
  input: Record<string, unknown>,
  answers: ReadonlyArray<QuestionAnswer> | null,
): Decision {
  if (!answers) return stoppedDecision;
  return { behavior: "allow", updatedInput: answeredInput(input, answers) };
}
