import { describe, expect, it } from "vite-plus/test";
import {
  answeredInput,
  questionDecision,
  readQuestions,
  stoppedDecision,
} from "./questions";

const input = {
  questions: [
    {
      question: "Which format should the export use?",
      header: "Format",
      options: [
        { label: "CSV", description: "Opens in any spreadsheet" },
        { label: "JSON", description: "For other services" },
      ],
      multiSelect: false,
    },
    {
      question: "Which columns should it include?",
      header: "Columns",
      options: [
        { label: "Clicks", description: "Raw click counts" },
        { label: "Revenue", description: "Attributed revenue" },
        { label: "Region", description: "Where the click came from" },
      ],
      multiSelect: true,
    },
  ],
  metadata: { source: "plan" },
};

describe("readQuestions", () => {
  it("keeps what Pogon shows", () => {
    expect(readQuestions(input)).toEqual([
      {
        header: "Format",
        question: "Which format should the export use?",
        options: [
          { label: "CSV", description: "Opens in any spreadsheet" },
          { label: "JSON", description: "For other services" },
        ],
        multiSelect: false,
      },
      {
        header: "Columns",
        question: "Which columns should it include?",
        options: [
          { label: "Clicks", description: "Raw click counts" },
          { label: "Revenue", description: "Attributed revenue" },
          { label: "Region", description: "Where the click came from" },
        ],
        multiSelect: true,
      },
    ]);
  });

  it("reads an open question without options", () => {
    expect(
      readQuestions({ questions: [{ question: "What should we call it?" }] }),
    ).toEqual([
      { question: "What should we call it?", options: [], multiSelect: false },
    ]);
  });

  it("refuses input it cannot show in full", () => {
    expect(readQuestions({})).toBeNull();
    expect(readQuestions({ questions: [] })).toBeNull();
    expect(
      readQuestions({ questions: [{ question: "Which?", options: [{}] }] }),
    ).toBeNull();
  });
});

describe("questionDecision", () => {
  it("allows with the original questions and an answer per question", () => {
    expect(
      questionDecision(input, [{ selected: [1] }, { selected: [2, 0] }]),
    ).toEqual({
      behavior: "allow",
      updatedInput: {
        ...input,
        answers: {
          "Which format should the export use?": "JSON",
          "Which columns should it include?": ["Clicks", "Region"],
        },
      },
    });
  });

  it("sends typed text instead of the word Other", () => {
    const { answers } = answeredInput(input, [
      { selected: [], other: "  Parquet  " },
      { selected: [1], other: "Device" },
    ]);
    expect(answers).toEqual({
      "Which format should the export use?": "Parquet",
      "Which columns should it include?": ["Revenue", "Device"],
    });
  });

  it("skips choices that are not options", () => {
    const { answers } = answeredInput(input, [
      { selected: [7] },
      { selected: [] },
    ]);
    expect(answers).toEqual({});
  });

  it("denies when the task stops before an answer", () => {
    expect(questionDecision(input, null)).toEqual(stoppedDecision);
    expect(stoppedDecision.behavior).toBe("deny");
  });
});
