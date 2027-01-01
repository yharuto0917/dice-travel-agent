import type { TravelPlanDraft, TripConditions } from "@repo/shared";
import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

const timestamp = (name: string) => text(name).notNull().default(sql`(CURRENT_TIMESTAMP)`);

// 認証は廃止。ユーザーは署名付き Cookie の匿名クライアントID（client_id）で識別する（#6）。
// 旧 users テーブルおよび user_id 外部キーは撤廃した。

/**
 * 旅行計画。計画本体は共有スキーマ（TravelPlanDraft/TravelPlan）に整合する
 * JSON カラムを単一の真実として保持し、一覧表示用に一部を非正規化する。
 */
export const plans = sqliteTable(
  "plans",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id").notNull(), // 署名付き Cookie の匿名クライアントID
    status: text("status", { enum: ["draft", "completed"] })
      .notNull()
      .default("draft"),
    title: text("title"),
    destinationPrefCode: text("destination_pref_code"),
    destinationPref: text("destination_pref"),
    conditions: text("conditions", { mode: "json" }).$type<TripConditions>(),
    plan: text("plan", { mode: "json" }).$type<TravelPlanDraft>(),
    /** 現行版ポインタ。更新の都度インクリメントし plan_versions と対応づける（#16）。 */
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at"),
    updatedAt: timestamp("updated_at"),
  },
  (t) => [index("plans_client_id_idx").on(t.clientId)],
);

/**
 * 計画のバージョン履歴（#16）。更新（finalize/復元/チャット編集）の都度、
 * 上書き前の plan を 1 行スナップショットする。差分表示・復元の基盤。
 */
export const planVersions = sqliteTable(
  "plan_versions",
  {
    id: text("id").primaryKey(),
    planId: text("plan_id")
      .notNull()
      .references(() => plans.id),
    version: integer("version").notNull(),
    plan: text("plan", { mode: "json" }).$type<TravelPlanDraft>(),
    label: text("label"),
    createdAt: timestamp("created_at"),
  },
  (t) => [
    index("plan_versions_plan_id_idx").on(t.planId),
    uniqueIndex("plan_versions_plan_id_version_unique").on(t.planId, t.version),
  ],
);

/**
 * レートリミット。クライアント × スコープ × 日(JST) でカウントする（#17）。
 * scope: "plan"=計画生成（2回/日）, "chat"=常駐チャット（20回/日）。
 */
export const rateLimits = sqliteTable(
  "rate_limits",
  {
    clientId: text("client_id").notNull(), // 署名付き Cookie の匿名クライアントID
    scope: text("scope", { enum: ["plan", "chat"] }).notNull(),
    day: text("day").notNull(), // "YYYY-MM-DD"（JST基準）
    count: integer("count").notNull().default(0),
    updatedAt: timestamp("updated_at"),
  },
  (t) => [primaryKey({ columns: [t.clientId, t.scope, t.day] })],
);

/** 常駐チャットのメッセージ履歴（#20） */
export const chatMessages = sqliteTable(
  "chat_messages",
  {
    id: text("id").primaryKey(),
    planId: text("plan_id")
      .notNull()
      .references(() => plans.id),
    role: text("role", { enum: ["user", "assistant", "system"] }).notNull(),
    content: text("content").notNull(),
    createdAt: timestamp("created_at"),
  },
  // 履歴は「この計画の新しい順」でページングする（#20）。planId だけの index では
  // 並べ替えにソートが入るため、cursor の全順序キー（created_at, id）まで含めた
  // 複合 index を張り、ページ取得を index スキャンだけで済ませる。
  (t) => [
    index("chat_messages_plan_id_idx").on(t.planId),
    index("chat_messages_plan_created_id_idx").on(t.planId, t.createdAt, t.id),
  ],
);

/** 生成・取得画像のメタ（R2キー・出典・帰属）（#18） */
export const images = sqliteTable(
  "images",
  {
    id: text("id").primaryKey(),
    planId: text("plan_id").references(() => plans.id),
    r2Key: text("r2_key"),
    url: text("url"),
    source: text("source"),
    attributionAuthor: text("attribution_author"),
    attributionUrl: text("attribution_url"),
    prompt: text("prompt"),
    generated: integer("generated", { mode: "boolean" }).notNull().default(false),
    createdAt: timestamp("created_at"),
  },
  (t) => [index("images_plan_id_idx").on(t.planId)],
);

/**
 * LLM 呼び出しのトークン・コスト・レイテンシ記録（#109）。
 * `PiHarness` の `onRunEnd` フックから `ctx.waitUntil` で非同期に書き込む。
 * 保持期間（既定 90 日, `LLM_CALLS_RETENTION_DAYS`）を超えた行は定期削除対象。
 */
export const llmCalls = sqliteTable(
  "llm_calls",
  {
    id: text("id").primaryKey(),
    planId: text("plan_id").notNull(),
    sessionRole: text("session_role").notNull(),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    reasoningTokens: integer("reasoning_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    estimatedCostUsd: real("estimated_cost_usd").notNull().default(0),
    latencyMs: integer("latency_ms").notNull().default(0),
    stopReason: text("stop_reason").notNull(),
    createdAt: timestamp("created_at"),
  },
  (t) => [
    index("llm_calls_plan_id_idx").on(t.planId),
    index("llm_calls_created_at_idx").on(t.createdAt),
    index("llm_calls_plan_role_created_idx").on(t.planId, t.sessionRole, t.createdAt),
  ],
);

export type PlanRow = typeof plans.$inferSelect;
export type PlanVersionRow = typeof planVersions.$inferSelect;
export type RateLimitRow = typeof rateLimits.$inferSelect;
export type ChatMessageRow = typeof chatMessages.$inferSelect;
export type ImageRow = typeof images.$inferSelect;
export type LlmCallRow = typeof llmCalls.$inferSelect;
