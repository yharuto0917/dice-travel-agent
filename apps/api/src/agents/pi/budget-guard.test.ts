import type { Message } from "@earendil-works/pi-ai";
import type { UsageState } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import {
  applyBudgetDegradation,
  DEFAULT_CHAT_TOKEN_BUDGET,
  DEFAULT_PLAN_TOKEN_BUDGET,
  evaluateTokenBudget,
  resolveTokenBudget,
  sumUsageTokens,
} from "./budget-guard";

function makeMessages(count: number): Message[] {
  const messages: Message[] = [
    { role: "system", content: "system prompt", timestamp: 1 } as unknown as Message,
  ];
  for (let i = 0; i < count; i++) {
    messages.push({
      role: "user",
      content: `msg-${i + 1}`,
      timestamp: i + 2,
    });
  }
  return messages;
}

describe("pi/budget-guard", () => {
  it("環境変数で計画・チャットのトークン予算を上書きできる", () => {
    expect(resolveTokenBudget({}, "planning")).toBe(DEFAULT_PLAN_TOKEN_BUDGET);
    expect(resolveTokenBudget({}, "chat")).toBe(DEFAULT_CHAT_TOKEN_BUDGET);
    expect(
      resolveTokenBudget(
        { LLM_BUDGET_PLAN_TOKENS: "80000", LLM_BUDGET_CHAT_TOKENS: "15000" },
        "planning",
      ),
    ).toBe(80_000);
    expect(
      resolveTokenBudget(
        { LLM_BUDGET_PLAN_TOKENS: "80000", LLM_BUDGET_CHAT_TOKENS: "15000" },
        "chat",
      ),
    ).toBe(15_000);
    expect(resolveTokenBudget({ LLM_BUDGET_PLAN_TOKENS: "-10" }, "planning")).toBe(
      DEFAULT_PLAN_TOKEN_BUDGET,
    );
  });

  it("UsageDoc の全モデル・全ツールから累積トークン数を合算する", () => {
    const usage: UsageState = {
      models: {
        "google/gemini-3.8-flash": {
          input: 1000,
          output: 500,
          cacheRead: 200,
          cacheWrite: 0,
          totalTokens: 1700,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      },
      tools: {
        touristSpotSearch: {
          input: 300,
          output: 100,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 400,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      },
    };
    expect(sumUsageTokens(usage)).toBe(2100);
    expect(sumUsageTokens(undefined)).toBe(0);
  });

  it("予算内は変更せず、警告域・超過時はシステム指示を保ったまま安全縮退する", () => {
    const msgs = makeMessages(12);

    const ok = evaluateTokenBudget(10_000, 100_000);
    expect(ok.level).toBe("ok");
    expect(applyBudgetDegradation(msgs, ok, 100)).toBe(msgs);

    const warning = evaluateTokenBudget(86_000, 100_000);
    expect(warning.level).toBe("warning");
    const warned = applyBudgetDegradation(msgs, warning, 100);
    expect(warned.length).toBe(msgs.length + 1);
    expect(String(warned.at(-1)?.content)).toContain("Budget Guard 通知");

    const exceeded = evaluateTokenBudget(100_000, 100_000);
    expect(exceeded.level).toBe("exceeded");
    const degraded = applyBudgetDegradation(msgs, exceeded, 100);
    // system (1) + tail (6) + stopNotice (1) = 8 件に安全圧縮される
    expect(degraded.length).toBe(8);
    expect(degraded[0]?.role).toBe("system");
    expect(String(degraded.at(-1)?.content)).toContain("Budget Guard 縮退モード");
  });
});
