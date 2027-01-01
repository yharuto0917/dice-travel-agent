import type { Message } from "@earendil-works/pi-ai";
import {
  defineExtension,
  type Extension,
  GenerationTask,
  hook,
  UsageDoc,
  type UsageState,
} from "@earendil-works/pi-durable";
import type { Bindings } from "../../env";
import type { PiSessionRole } from "./models";

/** 計画生成セッションの既定累積トークン予算（環境変数 `LLM_BUDGET_PLAN_TOKENS` で上書き可）。 */
export const DEFAULT_PLAN_TOKEN_BUDGET = 120_000;

/** チャットセッションの既定累積トークン予算（環境変数 `LLM_BUDGET_CHAT_TOKENS` で上書き可）。 */
export const DEFAULT_CHAT_TOKEN_BUDGET = 40_000;

/** 警告域の閾値比率（この割合以上で簡潔化・ツール抑制を促す）。 */
export const BUDGET_WARNING_RATIO = 0.85;

/** 予算超過時に直近メッセージとして保持する末尾件数（会話構造を壊さない最小ウィンドウ）。 */
const DEGRADED_TAIL_MESSAGES = 6;

export type BudgetStatus =
  | { readonly level: "ok"; readonly usedTokens: number; readonly limitTokens: number }
  | { readonly level: "warning"; readonly usedTokens: number; readonly limitTokens: number }
  | { readonly level: "exceeded"; readonly usedTokens: number; readonly limitTokens: number };

/** 環境変数とセッションロールからトークン予算上限を解決する。 */
export function resolveTokenBudget(
  env: Pick<Bindings, "LLM_BUDGET_PLAN_TOKENS" | "LLM_BUDGET_CHAT_TOKENS">,
  role: PiSessionRole,
): number {
  const raw =
    role === "chat" ? env.LLM_BUDGET_CHAT_TOKENS?.trim() : env.LLM_BUDGET_PLAN_TOKENS?.trim();
  const fallback = role === "chat" ? DEFAULT_CHAT_TOKEN_BUDGET : DEFAULT_PLAN_TOKEN_BUDGET;
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

/** `UsageDoc` の全モデル・全ツールから累積トークン数を合算する。 */
export function sumUsageTokens(usage: Readonly<UsageState> | undefined): number {
  if (!usage) return 0;
  let total = 0;
  for (const bucket of [usage.models, usage.tools]) {
    for (const u of Object.values(bucket)) {
      const entryTotal =
        typeof u.totalTokens === "number" && u.totalTokens > 0
          ? u.totalTokens
          : u.input + u.output + u.cacheRead;
      total += Math.max(0, entryTotal);
    }
  }
  return Math.round(total);
}

/** 累積使用量と上限から予算状態を判定する。 */
export function evaluateTokenBudget(usedTokens: number, limitTokens: number): BudgetStatus {
  if (usedTokens >= limitTokens) {
    return { level: "exceeded", usedTokens, limitTokens };
  }
  if (usedTokens >= Math.floor(limitTokens * BUDGET_WARNING_RATIO)) {
    return { level: "warning", usedTokens, limitTokens };
  }
  return { level: "ok", usedTokens, limitTokens };
}

/**
 * トークン予算状態に応じてリクエスト直前の `messages` を安全に縮退させる。
 * - `ok`: 変更なし
 * - `warning`: システム指示または末尾に「残予算僅少・簡潔収束」のガイダンスを添える
 * - `exceeded`: 先頭システムメッセージ + 直近数件のやり取りへ圧縮し、追加ツール呼び出しを
 *   行わず既存情報のみで安全に完結するよう指示を添える（計画・会話を壊さない）
 */
export function applyBudgetDegradation(
  messages: readonly Message[],
  status: BudgetStatus,
  nowMs: number = Date.now(),
): readonly Message[] {
  if (status.level === "ok") return messages;

  if (status.level === "warning") {
    const notice: Message = {
      role: "user",
      content:
        `[Budget Guard 通知] トークン使用量が予算上限に近づいています（${status.usedTokens}/${status.limitTokens}）。` +
        "不要な追加ツール呼び出しを控え、現在の情報で簡潔に回答・出力をまとめてください。",
      timestamp: nowMs,
    };
    return [...messages, notice];
  }

  // exceeded: 会話が壊れないよう先頭の system メッセージと直近のやり取りを保ちつつ安全縮退する
  const systemMessages = messages.filter((m) => m.role === "system");
  const nonSystem = messages.filter((m) => m.role !== "system");
  const keptTail = nonSystem.slice(-DEGRADED_TAIL_MESSAGES);
  const stopNotice: Message = {
    role: "user",
    content:
      `[Budget Guard 縮退モード] トークン予算上限（${status.limitTokens}）に達しました。` +
      "これ以上ツールを呼び出さず、これまでに取得済みの情報だけを使って安全に最終回答または計画出力を完了してください。",
    timestamp: nowMs,
  };
  return [...systemMessages, ...keptTail, stopNotice];
}

export interface BudgetGuardExtensionOptions {
  readonly getEnv: () => Pick<Bindings, "LLM_BUDGET_PLAN_TOKENS" | "LLM_BUDGET_CHAT_TOKENS">;
  readonly getSessionRole: () => PiSessionRole;
  /** 予算超過・警告発生時の観測コールバック（テスト・ログ用）。 */
  readonly onBudgetEvent?: (status: BudgetStatus) => void;
}

/**
 * `GenerationTask.beforeRequest` フックで `UsageDoc` の累積トークン予算を監視し、
 * 予算超過時に安全縮退を行う Budget Guard 拡張（#109）。
 */
export function createBudgetGuardExtension(options: BudgetGuardExtensionOptions): Extension {
  return defineExtension({
    name: "tabidice.budget-guard",
    hooks: [
      hook(GenerationTask, {
        async beforeRequest(request, api, ctx) {
          const usage = await api.snapshot(UsageDoc, api.conversationId, ctx);
          const usedTokens = sumUsageTokens(usage);
          const limitTokens = resolveTokenBudget(options.getEnv(), options.getSessionRole());
          const status = evaluateTokenBudget(usedTokens, limitTokens);

          if (status.level === "ok") return undefined;

          options.onBudgetEvent?.(status);
          const degraded = applyBudgetDegradation(request.messages, status, api.now());
          return { messages: degraded };
        },
      }),
    ],
  });
}
