import type { HitlQuestion } from "@repo/shared";
import { describe, expect, it } from "vitest";
import {
  answeredMap,
  answerInList,
  hasPending,
  MAX_HITL_ANSWER_LENGTH,
  makeQuestion,
  pendingQuestions,
  resolveAnswerQuestion,
  resolveSkipQuestion,
  skipInList,
  skipManyInList,
} from "./questions";

describe("hitl/questions", () => {
  it("makeQuestion creates a pending question with id", () => {
    const q = makeQuestion("行き先の優先度は？", ["温泉", "グルメ"]);
    expect(typeof q.id).toBe("string");
    expect(q.id.length).toBeGreaterThan(0);
    expect(q.status).toBe("pending");
    expect(q.answer).toBeNull();
    expect(q.options).toEqual(["温泉", "グルメ"]);
  });

  it("makeQuestion omits options when empty", () => {
    const q = makeQuestion("自由記述の質問");
    expect(q.options).toBeUndefined();
  });

  it("pendingQuestions / hasPending filter by status", () => {
    const qs: HitlQuestion[] = [
      { id: "a", question: "q1", answer: null, status: "pending" },
      { id: "b", question: "q2", answer: "x", status: "answered" },
      { id: "c", question: "q3", answer: null, status: "skipped" },
    ];
    expect(pendingQuestions(qs).map((q) => q.id)).toEqual(["a"]);
    expect(hasPending(qs)).toBe(true);
    expect(hasPending(qs.filter((q) => q.status !== "pending"))).toBe(false);
  });

  it("answerInList marks a single pending question answered without touching others or non-pending", () => {
    const qs: HitlQuestion[] = [
      { id: "a", question: "q1", answer: null, status: "pending" },
      { id: "b", question: "q2", answer: null, status: "pending" },
      { id: "c", question: "q3", answer: "既存", status: "answered" },
      { id: "d", question: "q4", answer: null, status: "skipped" },
    ];
    const next = answerInList(qs, "a", "回答");
    expect(next[0]).toMatchObject({ answer: "回答", status: "answered" });
    expect(next[1]).toMatchObject({ answer: null, status: "pending" });
    expect(answerInList(qs, "c", "上書き")[2]).toMatchObject({
      answer: "既存",
      status: "answered",
    });
    expect(answerInList(qs, "d", "上書き")[3]).toMatchObject({
      answer: null,
      status: "skipped",
    });
  });

  it("skipInList only skips pending questions", () => {
    const qs: HitlQuestion[] = [
      { id: "a", question: "q1", answer: "x", status: "answered" },
      { id: "b", question: "q2", answer: null, status: "pending" },
    ];
    const next = skipInList(qs, "a");
    expect(next.find((q) => q.id === "a")?.status).toBe("answered"); // 既回答は不変
    expect(skipInList(qs, "b").find((q) => q.id === "b")?.status).toBe("skipped");
  });

  it("skipManyInList skips all listed pending ids", () => {
    const qs: HitlQuestion[] = [
      { id: "a", question: "q1", answer: null, status: "pending" },
      { id: "b", question: "q2", answer: null, status: "pending" },
      { id: "c", question: "q3", answer: "x", status: "answered" },
    ];
    const next = skipManyInList(qs, ["a", "b", "c"]);
    expect(next.map((q) => q.status)).toEqual(["skipped", "skipped", "answered"]);
  });

  it("answeredMap maps question text to answer for answered only", () => {
    const qs: HitlQuestion[] = [
      { id: "a", question: "予算は？", answer: "5万円", status: "answered" },
      { id: "b", question: "未回答", answer: null, status: "pending" },
    ];
    expect(answeredMap(qs)).toEqual({ "予算は？": "5万円" });
  });

  it("resolveAnswerQuestion rejects unknown, non-pending, and blank answers", () => {
    const qs: HitlQuestion[] = [
      { id: "q-1", question: "予算は？", answer: null, status: "pending" },
      { id: "q-2", question: "宿は？", answer: "旅館", status: "answered" },
      { id: "q-3", question: "移動は？", answer: null, status: "skipped" },
    ];
    expect(resolveAnswerQuestion(qs, "inert-id", "INERT_MARKER")).toBeNull();
    expect(resolveAnswerQuestion(qs, "q-2", "上書き")).toBeNull();
    expect(resolveAnswerQuestion(qs, "q-3", "上書き")).toBeNull();
    expect(resolveAnswerQuestion(qs, "q-1", "   \n\t  ")).toBeNull();
  });

  it("resolveAnswerQuestion trims and enforces MAX_HITL_ANSWER_LENGTH on pending questions", () => {
    const qs: HitlQuestion[] = [
      { id: "q-1", question: "希望は？", answer: null, status: "pending" },
    ];
    const oversized = "あ".repeat(MAX_HITL_ANSWER_LENGTH + 150);
    const resolved = resolveAnswerQuestion(qs, "q-1", `  ${oversized}  `);
    expect(resolved).not.toBeNull();
    expect(resolved?.answer).toHaveLength(MAX_HITL_ANSWER_LENGTH);
    expect(resolved?.questions[0]).toMatchObject({
      id: "q-1",
      status: "answered",
      answer: "あ".repeat(MAX_HITL_ANSWER_LENGTH),
    });
  });

  it("resolveSkipQuestion rejects unknown and non-pending ids, and skips pending ids", () => {
    const qs: HitlQuestion[] = [
      { id: "q-1", question: "予算は？", answer: null, status: "pending" },
      { id: "q-2", question: "宿は？", answer: "旅館", status: "answered" },
    ];
    expect(resolveSkipQuestion(qs, "unknown-id")).toBeNull();
    expect(resolveSkipQuestion(qs, "q-2")).toBeNull();
    const skipped = resolveSkipQuestion(qs, "q-1");
    expect(skipped?.[0]?.status).toBe("skipped");
    expect(skipped?.[1]?.status).toBe("answered");
  });
});
