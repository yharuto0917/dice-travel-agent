import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { EntryRecord, RunEnd, RunEndApi, UsageState } from "@earendil-works/pi-durable";
import { describe, expect, it, vi } from "vitest";
import type { Bindings } from "../../env";
import {
  createUsageTrackingExtension,
  extractLlmCallRecords,
  fallbackRecordsFromUsageDoc,
  LLM_CALLS_DEFAULT_RETENTION_DAYS,
  type LlmCallInsert,
  resolveRetentionDays,
} from "./usage-tracking";

function makeAssistantEntry(params: {
  id: number;
  model: string;
  input: number;
  output: number;
  reasoning?: number;
  cacheRead?: number;
  costTotal: number;
  stopReason: "stop" | "toolUse" | "length" | "error" | "aborted";
  timestamp: number;
}): EntryRecord {
  return {
    id: params.id,
    conversationId: 1,
    kind: "pi.assistant",
    model: [
      {
        role: "assistant",
        content: [{ type: "text", text: "ok" }],
        api: "google-generative-ai",
        provider: "google",
        model: params.model,
        usage: {
          input: params.input,
          output: params.output,
          cacheRead: params.cacheRead ?? 0,
          cacheWrite: 0,
          reasoning: params.reasoning,
          totalTokens: params.input + params.output + (params.cacheRead ?? 0),
          cost: {
            input: params.costTotal / 2,
            output: params.costTotal / 2,
            cacheRead: 0,
            cacheWrite: 0,
            total: params.costTotal,
          },
        },
        stopReason: params.stopReason,
        timestamp: params.timestamp,
      },
    ],
  } as unknown as EntryRecord;
}

describe("pi/usage-tracking", () => {
  it("ラン内エントリから LLM 呼び出しごとのトークン・コスト・レイテンシを抽出する", () => {
    const userEntry = {
      id: 1,
      conversationId: 1,
      kind: "pi.user",
      model: [{ role: "user", content: "計画を作って", timestamp: 1_700_000_000_000 }],
    } as unknown as EntryRecord;

    const assistant1 = makeAssistantEntry({
      id: 2,
      model: "gemini-3.8-flash",
      input: 1200,
      output: 400,
      reasoning: 150,
      cacheRead: 300,
      costTotal: 0.0048,
      stopReason: "toolUse",
      timestamp: 1_700_000_001_250,
    });

    const rows = extractLlmCallRecords([userEntry, assistant1], {
      planId: "plan-1",
      sessionRole: "planning",
      createId: () => "call-1",
    });

    expect(rows).toEqual([
      {
        id: "call-1",
        planId: "plan-1",
        sessionRole: "planning",
        model: "gemini-3.8-flash",
        inputTokens: 1200,
        outputTokens: 400,
        reasoningTokens: 150,
        cacheReadTokens: 300,
        estimatedCostUsd: 0.0048,
        latencyMs: 1250,
        stopReason: "toolUse",
        createdAt: new Date(1_700_000_001_250).toISOString(),
      },
    ]);
  });

  it("UsageDoc からフォールバックレコードを生成できる", () => {
    const usage: UsageState = {
      models: {
        "google/gemini-3.8-flash": {
          input: 500,
          output: 200,
          cacheRead: 50,
          cacheWrite: 0,
          reasoning: 40,
          totalTokens: 750,
          cost: {
            input: 0.00075,
            output: 0.0015,
            cacheRead: 0.0000075,
            cacheWrite: 0,
            total: 0.0022575,
          },
        },
      },
      tools: {},
    };

    const rows = fallbackRecordsFromUsageDoc(usage, {
      planId: "plan-2",
      sessionRole: "chat",
      stopReason: "model_error",
      nowIso: "2026-06-01T00:00:00.000Z",
      createId: () => "fallback-1",
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "fallback-1",
      planId: "plan-2",
      sessionRole: "chat",
      model: "gemini-3.8-flash",
      inputTokens: 500,
      outputTokens: 200,
      reasoningTokens: 40,
      cacheReadTokens: 50,
      estimatedCostUsd: 0.0022575,
      stopReason: "model_error",
    });
  });

  it("保持期間設定を環境変数で上書きでき、不正値は既定 90 日にフォールバックする", () => {
    expect(resolveRetentionDays({})).toBe(LLM_CALLS_DEFAULT_RETENTION_DAYS);
    expect(resolveRetentionDays({ LLM_CALLS_RETENTION_DAYS: "30" })).toBe(30);
    expect(resolveRetentionDays({ LLM_CALLS_RETENTION_DAYS: "0" })).toBe(90);
    expect(resolveRetentionDays({ LLM_CALLS_RETENTION_DAYS: "abc" })).toBe(90);
  });

  it("onRunEnd フックの書き込みが失敗しても例外が漏れず、waitUntil で非同期に完結する", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const pending: Promise<unknown>[] = [];
    const written: LlmCallInsert[][] = [];

    const ext = createUsageTrackingExtension({
      getEnv: () => ({}) as Bindings,
      getPlanId: () => "plan-err",
      getSessionRole: () => "planning",
      waitUntil: (p) => {
        pending.push(p);
      },
      writer: async (rows) => {
        written.push([...rows]);
        throw new Error("D1 transient error");
      },
    });

    const onRunEnd = (
      ext.hooks?.[0]?.handlers as {
        onRunEnd?: (e: RunEnd, a: RunEndApi, c: typeof BACKGROUND_CONTEXT) => void;
      }
    )?.onRunEnd;
    expect(onRunEnd).toBeDefined();

    const api = {
      conversationId: 1,
      entries: async () => ({
        items: [
          makeAssistantEntry({
            id: 2,
            model: "gemini-3.8-flash",
            input: 100,
            output: 50,
            costTotal: 0.001,
            stopReason: "stop",
            timestamp: 1_700_000_000_500,
          }),
        ],
      }),
      snapshot: async () => undefined,
    } as unknown as RunEndApi;

    // 同期的に例外を投げないこと
    expect(() =>
      onRunEnd?.(
        {
          kind: "answered",
          reason: "answer",
          taskId: 1 as never,
          first: 1 as never,
          answer: 2 as never,
          last: 2 as never,
        },
        api,
        BACKGROUND_CONTEXT,
      ),
    ).not.toThrow();

    // waitUntil に渡された Promise も reject しないこと
    await expect(Promise.all(pending)).resolves.toBeDefined();
    expect(written).toHaveLength(1);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});
