import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
  defineExtension,
  type EntryRecord,
  type Extension,
  GenerationTask,
  hook,
  type RunEnd,
  type RunEndApi,
  UsageDoc,
  type UsageState,
} from "@earendil-works/pi-durable";
import { lt } from "drizzle-orm";
import { getDb } from "../../db/client";
import { llmCalls } from "../../db/schema";
import type { Bindings } from "../../env";
import type { PiSessionRole } from "./models";

/**
 * D1 `llm_calls` テーブルの既定保持期間（日）。
 * 90 日を超えた計測レコードは定期メンテナンス（`purgeExpiredLlmCalls`）で削除する。
 */
export const LLM_CALLS_DEFAULT_RETENTION_DAYS = 90;

/** D1 `llm_calls` 挿入用レコード。 */
export interface LlmCallInsert {
  readonly id: string;
  readonly planId: string;
  readonly sessionRole: PiSessionRole;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly cacheReadTokens: number;
  readonly estimatedCostUsd: number;
  readonly latencyMs: number;
  readonly stopReason: string;
  readonly createdAt: string;
}

/** 保持日数を環境変数から解決する。未設定・不正値時は既定 90 日。 */
export function resolveRetentionDays(env: Pick<Bindings, "LLM_CALLS_RETENTION_DAYS">): number {
  const raw = env.LLM_CALLS_RETENTION_DAYS?.trim();
  if (!raw) return LLM_CALLS_DEFAULT_RETENTION_DAYS;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return LLM_CALLS_DEFAULT_RETENTION_DAYS;
  return parsed;
}

/**
 * ラン内の `EntryRecord[]` から、各 AssistantMessage 単位の `LlmCallInsert` 配列を抽出する。
 * タイムスタンプ差分を用いて各呼び出しの概算 `latencyMs` を算出する。
 */
export function extractLlmCallRecords(
  entries: readonly EntryRecord[],
  meta: {
    readonly planId: string;
    readonly sessionRole: PiSessionRole;
    readonly nowIso?: string;
    readonly createId?: () => string;
  },
): LlmCallInsert[] {
  const createId = meta.createId ?? (() => crypto.randomUUID());
  const rows: LlmCallInsert[] = [];
  let prevTimestampMs: number | null = null;

  for (const entry of entries) {
    const modelMessages = entry.model ?? [];
    for (const msg of modelMessages) {
      if (msg.role === "assistant") {
        const assistant = msg as AssistantMessage;
        const msgTs = typeof assistant.timestamp === "number" ? assistant.timestamp : null;
        const latencyMs =
          prevTimestampMs !== null && msgTs !== null && msgTs >= prevTimestampMs
            ? Math.round(msgTs - prevTimestampMs)
            : 0;
        rows.push({
          id: createId(),
          planId: meta.planId,
          sessionRole: meta.sessionRole,
          model: assistant.model,
          inputTokens: Math.max(0, Math.round(assistant.usage.input)),
          outputTokens: Math.max(0, Math.round(assistant.usage.output)),
          reasoningTokens: Math.max(0, Math.round(assistant.usage.reasoning ?? 0)),
          cacheReadTokens: Math.max(0, Math.round(assistant.usage.cacheRead)),
          estimatedCostUsd: Number.isFinite(assistant.usage.cost.total)
            ? assistant.usage.cost.total
            : 0,
          latencyMs,
          stopReason: assistant.stopReason,
          createdAt:
            msgTs !== null
              ? new Date(msgTs).toISOString()
              : (meta.nowIso ?? new Date().toISOString()),
        });
        if (msgTs !== null) prevTimestampMs = msgTs;
      } else if ("timestamp" in msg && typeof msg.timestamp === "number") {
        prevTimestampMs = msg.timestamp;
      }
    }
  }

  return rows;
}

/**
 * `UsageDoc` のモデル別累積値からフォールバック用の集計レコードを生成する。
 * ラン内エントリからアシスタント応答が取得できなかった場合（異常終了等）に使用する。
 */
export function fallbackRecordsFromUsageDoc(
  usage: Readonly<UsageState>,
  meta: {
    readonly planId: string;
    readonly sessionRole: PiSessionRole;
    readonly stopReason: string;
    readonly nowIso?: string;
    readonly createId?: () => string;
  },
): LlmCallInsert[] {
  const createId = meta.createId ?? (() => crypto.randomUUID());
  const createdAt = meta.nowIso ?? new Date().toISOString();
  const rows: LlmCallInsert[] = [];

  for (const [modelKey, u] of Object.entries(usage.models)) {
    const model = modelKey.includes("/")
      ? modelKey.split("/").slice(1).join("/") || modelKey
      : modelKey;
    rows.push({
      id: createId(),
      planId: meta.planId,
      sessionRole: meta.sessionRole,
      model,
      inputTokens: Math.max(0, Math.round(u.input)),
      outputTokens: Math.max(0, Math.round(u.output)),
      reasoningTokens: Math.max(0, Math.round(u.reasoning ?? 0)),
      cacheReadTokens: Math.max(0, Math.round(u.cacheRead)),
      estimatedCostUsd: Number.isFinite(u.cost.total) ? u.cost.total : 0,
      latencyMs: 0,
      stopReason: meta.stopReason,
      createdAt,
    });
  }

  return rows;
}

/** D1 `llm_calls` へレコードを書き込む。呼び出し側で例外を捕捉して非ブロッキング運用すること。 */
export async function persistLlmCalls(
  env: Pick<Bindings, "DB">,
  rows: readonly LlmCallInsert[],
): Promise<void> {
  if (rows.length === 0) return;
  const db = getDb(env as Bindings);
  await db.insert(llmCalls).values([...rows]);
}

/**
 * 保持期間（既定 90 日）を超過した `llm_calls` レコードを削除する。
 * SQLite の `CURRENT_TIMESTAMP` と ISO8601 文字列の比較に対応するため UTC ISO 形式で境界を作る。
 */
export async function purgeExpiredLlmCalls(
  env: Pick<Bindings, "DB" | "LLM_CALLS_RETENTION_DAYS">,
  now: Date = new Date(),
): Promise<{ cutoffIso: string }> {
  const retentionDays = resolveRetentionDays(env);
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
  const cutoffIso = cutoff.toISOString();
  const db = getDb(env as Bindings);
  await db.delete(llmCalls).where(lt(llmCalls.createdAt, cutoffIso));
  return { cutoffIso };
}

export interface UsageTrackingExtensionOptions {
  readonly getEnv: () => Bindings;
  readonly getPlanId: () => string;
  readonly getSessionRole: () => PiSessionRole;
  /** Durable Object の `ctx.waitUntil` へ非同期書き込みを委譲するコールバック。 */
  readonly waitUntil?: (promise: Promise<unknown>) => void;
  /** テスト用差し替えライター（省略時は D1 `persistLlmCalls`）。 */
  readonly writer?: (rows: readonly LlmCallInsert[]) => Promise<void>;
}

/**
 * `PiHarness` の `GenerationTask.onRunEnd` フックで LLM usage・コストを収集し、
 * `ctx.waitUntil` で D1 `llm_calls` へ非同期記録する拡張（#109）。
 *
 * 記録失敗は catch して警告ログのみ出力し、ユーザー応答や後続処理を決してブロックしない。
 */
export function createUsageTrackingExtension(options: UsageTrackingExtensionOptions): Extension {
  const scheduleBackground = (work: Promise<unknown>) => {
    const safeWork = work.catch((error) => {
      console.warn(
        `[usage-tracking:${options.getPlanId()}] D1 llm_calls への記録に失敗しました（応答は継続）:`,
        error,
      );
    });
    if (options.waitUntil) {
      options.waitUntil(safeWork);
    }
  };

  const collectAndPersist = async (
    end: RunEnd,
    api: RunEndApi,
    ctx: Parameters<NonNullable<Parameters<typeof hook<typeof GenerationTask>>[1]["onRunEnd"]>>[2],
  ) => {
    const planId = options.getPlanId();
    const sessionRole = options.getSessionRole();

    let rows: LlmCallInsert[] = [];
    if (end.first !== undefined && end.last !== undefined) {
      const page = await api.entries(
        { minEntryId: end.first, maxEntryId: end.last, order: "ascending" },
        200,
        undefined,
        ctx,
      );
      rows = extractLlmCallRecords(page.items, { planId, sessionRole });
    }

    if (rows.length === 0) {
      const usageDoc = await api.snapshot(UsageDoc, api.conversationId, ctx);
      if (usageDoc) {
        const stopReason = end.kind === "answered" ? end.reason : end.reason;
        rows = fallbackRecordsFromUsageDoc(usageDoc, { planId, sessionRole, stopReason });
      }
    }

    if (rows.length === 0) return;

    if (options.writer) {
      await options.writer(rows);
    } else {
      await persistLlmCalls(options.getEnv(), rows);
    }
  };

  return defineExtension({
    name: "tabidice.usage-tracking",
    hooks: [
      hook(GenerationTask, {
        onRunEnd(end, api, ctx) {
          scheduleBackground(collectAndPersist(end, api, ctx));
        },
      }),
    ],
  });
}
