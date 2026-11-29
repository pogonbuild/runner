import { Schema } from "effect";

export const maxQuestionAnswer = 4_000;

export const QuestionOption = Schema.Struct({
  label: Schema.String,
  description: Schema.optional(Schema.String),
});
export type QuestionOption = typeof QuestionOption.Type;

export const AskedQuestion = Schema.Struct({
  header: Schema.optional(Schema.String),
  question: Schema.String,
  options: Schema.Array(QuestionOption),
  multiSelect: Schema.Boolean,
});
export type AskedQuestion = typeof AskedQuestion.Type;

export const TaskQuestion = Schema.Struct({
  id: Schema.String,
  questions: Schema.Array(AskedQuestion),
});
export type TaskQuestion = typeof TaskQuestion.Type;

export const QuestionAnswer = Schema.Struct({
  selected: Schema.Array(Schema.Int),
  other: Schema.optional(Schema.String),
});
export type QuestionAnswer = typeof QuestionAnswer.Type;

export const QuestionReply = Schema.Struct({
  questionId: Schema.String,
  answers: Schema.Array(QuestionAnswer),
});
export type QuestionReply = typeof QuestionReply.Type;

export const TaskQuestionAsked = Schema.TaggedStruct("TaskQuestionAsked", {
  taskId: Schema.String,
  question: TaskQuestion,
});
export type TaskQuestionAsked = typeof TaskQuestionAsked.Type;

export const AnswerQuestion = Schema.TaggedStruct("AnswerQuestion", {
  taskId: Schema.String,
  questionId: Schema.String,
  answers: Schema.Array(QuestionAnswer),
});
export type AnswerQuestion = typeof AnswerQuestion.Type;

export function questionAnswered(
  question: AskedQuestion,
  answer: QuestionAnswer | undefined,
) {
  if (!answer) return false;
  const other = answer.other?.trim() ?? "";
  if (other.length > maxQuestionAnswer) return false;
  const picked = new Set(answer.selected);
  const inRange = [...picked].every(
    (index) =>
      Number.isInteger(index) && index >= 0 && index < question.options.length,
  );
  const count = picked.size + (other ? 1 : 0);
  return inRange && count > 0 && (question.multiSelect || count === 1);
}

export function questionsAnswered(
  question: TaskQuestion,
  answers: ReadonlyArray<QuestionAnswer>,
) {
  return (
    answers.length === question.questions.length &&
    question.questions.every((entry, index) =>
      questionAnswered(entry, answers[index]),
    )
  );
}

export function answerSummary(
  question: TaskQuestion,
  answers: ReadonlyArray<QuestionAnswer>,
) {
  return question.questions
    .map((entry, index) => {
      const answer = answers[index];
      const labels = [...new Set(answer?.selected ?? [])]
        .sort((a, b) => a - b)
        .flatMap((choice) => {
          const label = entry.options[choice]?.label;
          return label ? [label] : [];
        });
      const other = answer?.other?.trim();
      return [...labels, ...(other ? [other] : [])].join(", ");
    })
    .filter(Boolean)
    .join("; ");
}
