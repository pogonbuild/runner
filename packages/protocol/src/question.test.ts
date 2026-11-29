import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  answerSummary,
  BrowserMessageJson,
  QuestionReply,
  questionsAnswered,
  RoomMessageJson,
  RunnerMessageJson,
  type TaskQuestion,
} from "./index";

const question: TaskQuestion = {
  id: "q1",
  questions: [
    {
      header: "Export",
      question: "Which format should the export use?",
      options: [
        { label: "CSV", description: "Opens in any spreadsheet" },
        { label: "JSON" },
      ],
      multiSelect: false,
    },
    {
      header: "Columns",
      question: "Which columns should it include?",
      options: [
        { label: "Clicks", description: "Raw click counts" },
        { label: "Revenue", description: "Attributed revenue" },
        { label: "Region" },
      ],
      multiSelect: true,
    },
  ],
};

describe("question messages", () => {
  it("round-trips a question from the runner", () => {
    const message = {
      _tag: "TaskQuestionAsked",
      taskId: "task-1",
      question,
    } as const;
    const json = Schema.encodeSync(RunnerMessageJson)(message);
    expect(Schema.decodeUnknownSync(RunnerMessageJson)(json)).toEqual(message);
  });

  it("round-trips an answer to the runner", () => {
    const message = {
      _tag: "AnswerQuestion",
      taskId: "task-1",
      questionId: "q1",
      answers: [{ selected: [0] }, { selected: [0, 2], other: "Device" }],
    } as const;
    const json = Schema.encodeSync(RoomMessageJson)(message);
    expect(Schema.decodeUnknownSync(RoomMessageJson)(json)).toEqual(message);
  });

  it("carries the pending question on the run for the browser", () => {
    const message = {
      _tag: "TaskRunChanged",
      taskId: "task-1",
      run: {
        phase: "waiting",
        plan: [],
        log: [],
        changes: [],
        question,
        askedAt: 1,
      },
    } as const;
    const json = Schema.encodeSync(BrowserMessageJson)(message);
    expect(Schema.decodeUnknownSync(BrowserMessageJson)(json)).toEqual(message);
  });

  it("rejects a question without multiSelect or with bad answers", () => {
    expect(() =>
      Schema.decodeUnknownSync(RunnerMessageJson)(
        JSON.stringify({
          _tag: "TaskQuestionAsked",
          taskId: "t",
          question: {
            id: "q",
            questions: [{ question: "Which?", options: [] }],
          },
        }),
      ),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(QuestionReply)({
        questionId: "q1",
        answers: [{ selected: ["CSV"] }],
      }),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(QuestionReply)({
        questionId: "q1",
        answers: [{ selected: [0.5] }],
      }),
    ).toThrow();
  });
});

describe("questionsAnswered", () => {
  it("needs every question answered", () => {
    expect(questionsAnswered(question, [{ selected: [1] }])).toBe(false);
    expect(
      questionsAnswered(question, [{ selected: [1] }, { selected: [] }]),
    ).toBe(false);
    expect(
      questionsAnswered(question, [
        { selected: [], other: "Parquet" },
        { selected: [0, 1] },
      ]),
    ).toBe(true);
  });

  it("allows one answer on a single choice question", () => {
    expect(
      questionsAnswered(question, [{ selected: [0, 1] }, { selected: [0] }]),
    ).toBe(false);
    expect(
      questionsAnswered(question, [
        { selected: [0], other: "Parquet" },
        { selected: [0] },
      ]),
    ).toBe(false);
  });

  it("refuses options that do not exist", () => {
    expect(
      questionsAnswered(question, [{ selected: [2] }, { selected: [0] }]),
    ).toBe(false);
    expect(
      questionsAnswered(question, [{ selected: [0] }, { selected: [-1] }]),
    ).toBe(false);
  });
});

describe("answerSummary", () => {
  it("lists the chosen labels and the typed answer", () => {
    expect(
      answerSummary(question, [
        { selected: [0] },
        { selected: [2, 0], other: "Device" },
      ]),
    ).toBe("CSV; Clicks, Region, Device");
  });
});
