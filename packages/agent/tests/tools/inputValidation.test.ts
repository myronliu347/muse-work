import { describe, expect, it } from "vitest";
import { validateToolInput } from "../../src/tools/inputValidation.js";
import { askUserQuestionTool } from "../../src/tools/askUserQuestion.js";
import { taskUpdateTool } from "../../src/tools/taskManagementTools.js";

const askSchema = askUserQuestionTool.config.function.parameters;

describe("validateToolInput", () => {
  it("names a missing taskId instead of letting the tool invent one", () => {
    const message = validateToolInput(
      "TaskUpdate",
      taskUpdateTool.config.function.parameters,
      { id: "1" },
    );
    expect(message).toContain("The required parameter `taskId` is missing");
    expect(message).toContain("An unexpected parameter `id` was provided");
  });

  it("reaches AskUserQuestion option labels seven levels down", () => {
    const missing = validateToolInput("AskUserQuestion", askSchema, {
      questions: [
        {
          question: "Which?",
          header: "Pick",
          options: [{ label: "A", description: "a" }, { description: "b" }],
        },
      ],
    });
    expect(missing).toContain(
      "The required parameter `questions[0].options[1].label` is missing",
    );

    const wrongType = validateToolInput("AskUserQuestion", askSchema, {
      questions: [
        {
          question: "Which?",
          header: "Pick",
          options: [
            { label: "A", description: "a" },
            { label: 42, description: "b" },
          ],
        },
      ],
    });
    expect(wrongType).toContain(
      "The parameter `questions[0].options[1].label` type is expected as `string` but provided as `integer`",
    );

    const empty = validateToolInput("AskUserQuestion", askSchema, {
      questions: [
        {
          question: "Which?",
          header: "Pick",
          options: [
            { label: "A", description: "a" },
            { label: "", description: "b" },
          ],
        },
      ],
    });
    expect(empty).toBeNull();
  });
});

describe("length ceilings", () => {
  const question = (header: string) => ({
    question: "Which?",
    header,
    options: [
      { label: "A", description: "a" },
      { label: "B", description: "b" },
    ],
  });

  it("rejects more items than maxItems and names both counts", () => {
    const message = validateToolInput("AskUserQuestion", askSchema, {
      questions: Array.from({ length: 5 }, () => question("Pick")),
    });

    expect(message).toContain(
      "The parameter `questions` is invalid: expected at most 4 items but provided 5",
    );
  });

  it("rejects a header longer than maxLength", () => {
    const message = validateToolInput("AskUserQuestion", askSchema, {
      questions: [question("a".repeat(13))],
    });

    expect(message).toContain(
      "The parameter `questions[0].header` is invalid: expected at most 12 characters but provided 13",
    );
  });

  it("counts characters as Unicode code points, not UTF-16 units", () => {
    // 12 emoji are 12 characters but 24 JS `length` units: a legal header.
    const message = validateToolInput("AskUserQuestion", askSchema, {
      questions: [question("🙂".repeat(12))],
    });

    expect(message).toBeNull();
  });

  it("rejects rather than truncating the over-limit value", () => {
    const message = validateToolInput("AskUserQuestion", askSchema, {
      questions: [question("a".repeat(20))],
    });

    expect(message).toContain("provided 20");
    // No partial value is handed back to the tool: the validator only reports.
    expect(message).not.toContain("a".repeat(13));
  });
});
