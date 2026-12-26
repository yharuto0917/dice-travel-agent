import type { RateLimitStatus, RateScope } from "@repo/shared";
import { and, eq, sql } from "drizzle-orm";
import type { getDb } from "../db/client";
import { rateLimits } from "../db/schema";
import type { Bindings } from "../env";

/**
 * スコープ別の1日あたり既定上限（Cookie 単位, #17）。
 * 本番環境では環境変数未設定のままこの既定値を使う。
 * - plan: 計画生成は 2回/日
 * - chat: 常駐チャットは 20回/日
 */
export const RATE_LIMITS: Record<RateScope, number> = {
  plan: 2,
  chat: 20,
};

/** レートリミット解決に参照する環境変数サブセット（#106）。 */
export type RateLimitEnv = Pick<
  Bindings,
  "RATE_LIMIT_PLAN_DAILY" | "RATE_LIMIT_CHAT_DAILY" | "RATE_LIMIT_ALLOWLIST_CLIENT_IDS"
>;

const RATE_LIMIT_ENV_KEY: Record<
  RateScope,
  keyof Pick<Bindings, "RATE_LIMIT_PLAN_DAILY" | "RATE_LIMIT_CHAT_DAILY">
> = {
  plan: "RATE_LIMIT_PLAN_DAILY",
  chat: "RATE_LIMIT_CHAT_DAILY",
};

/** JST（UTC+9）。日次リセットの境界はこのオフセットで判定する。 */
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

type Db = ReturnType<typeof getDb>;

/**
 * 正の整数文字列を安全に数値へ変換する。
 * 未設定・空文字・非整数（小数/記号混入）・0以下・安全整数超過は null を返し、
 * 呼び出し側で本番既定値へフォールバックさせる。
 */
function parsePositiveInt(raw: string | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
  return parsed;
}

/**
 * 環境変数を考慮したスコープ別1日上限を解決する純粋関数（#106）。
 * `RATE_LIMIT_PLAN_DAILY` / `RATE_LIMIT_CHAT_DAILY` が正の整数文字列なら上書きし、
 * 未設定・不正値時は本番既定値（`plan: 2`, `chat: 20`）へ安全にフォールバックする。
 */
export function resolveRateLimit(scope: RateScope, env?: RateLimitEnv): number {
  const override = parsePositiveInt(env?.[RATE_LIMIT_ENV_KEY[scope]]);
  return override ?? RATE_LIMITS[scope];
}

/**
 * 指定クライアントが `RATE_LIMIT_ALLOWLIST_CLIENT_IDS`（カンマ区切り）に含まれるか判定する（#106）。
 * 一致するクライアントは stg 検証や自動テスト用にレート制限チェックをバイパスする。
 */
export function isRateLimitAllowlisted(clientId: string, env?: RateLimitEnv): boolean {
  if (!clientId || !env?.RATE_LIMIT_ALLOWLIST_CLIENT_IDS) return false;
  for (const entry of env.RATE_LIMIT_ALLOWLIST_CLIENT_IDS.split(",")) {
    const trimmed = entry.trim();
    if (trimmed && trimmed === clientId) return true;
  }
  return false;
}

/**
 * JST 基準の "YYYY-MM-DD" を返す。レートリミットの日次カウンタのキーに使う。
 * UTC からの単純なオフセットで JST の暦日を求める（DST が無いため安全）。
 */
export function jstDayKey(now: Date): string {
  const jst = new Date(now.getTime() + JST_OFFSET_MS);
  const y = jst.getUTCFullYear();
  const m = String(jst.getUTCMonth() + 1).padStart(2, "0");
  const d = String(jst.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * 次に当日カウンタがリセットされる時刻（翌 JST 00:00）を UTC の ISO 文字列で返す。
 * 超過時 UX の「次回可能時刻」表示に使う。
 */
export function nextResetAt(now: Date): string {
  const jst = new Date(now.getTime() + JST_OFFSET_MS);
  // 翌日 0:00(JST) を UTC 実時刻へ戻す（JST の暦値 -9h が UTC 実時刻）。
  const nextJstMidnight = Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate() + 1);
  return new Date(nextJstMidnight - JST_OFFSET_MS).toISOString();
}

/** 使用回数からレート制限状況（残回数・リセット時刻）を組み立てる純粋関数。 */
export function buildStatus(
  scope: RateScope,
  used: number,
  now: Date,
  env?: RateLimitEnv,
): RateLimitStatus {
  const limit = resolveRateLimit(scope, env);
  return {
    scope,
    limit,
    used,
    remaining: Math.max(0, limit - used),
    resetAt: nextResetAt(now),
  };
}

/** 消費判定の結果。`allowed=false` のとき呼び出し側は 429 を返す。 */
export type RateLimitResult = RateLimitStatus & { allowed: boolean };

/**
 * 1回分を原子的に消費する（#17 / #106）。
 *
 * `INSERT ... ON CONFLICT DO UPDATE SET count = count + 1 WHERE count < limit RETURNING count`
 * を1文で発行する。上限未満なら +1 して新しい値を返し、上限到達済みなら
 * 更新が発火せず RETURNING が空になる。これにより「拒否されたリクエストで
 * カウンタを無駄に膨張させない」かつ「チェックと加算の競合を避ける」を両立する。
 *
 * `RATE_LIMIT_ALLOWLIST_CLIENT_IDS` に一致するクライアントはカウンタを消費せず
 * `allowed: true`（`used: 0`, `remaining: limit`）を返し、レスポンス形を維持する。
 */
export async function consumeRateLimit(
  db: Db,
  clientId: string,
  scope: RateScope,
  now: Date = new Date(),
  env?: RateLimitEnv,
): Promise<RateLimitResult> {
  if (isRateLimitAllowlisted(clientId, env)) {
    return { ...buildStatus(scope, 0, now, env), allowed: true };
  }

  const limit = resolveRateLimit(scope, env);
  const day = jstDayKey(now);
  const updatedAt = now.toISOString();

  const updated = await db
    .insert(rateLimits)
    .values({ clientId, scope, day, count: 1, updatedAt })
    .onConflictDoUpdate({
      target: [rateLimits.clientId, rateLimits.scope, rateLimits.day],
      set: { count: sql`${rateLimits.count} + 1`, updatedAt },
      setWhere: sql`${rateLimits.count} < ${limit}`,
    })
    .returning({ count: rateLimits.count });

  const [row] = updated;
  if (row) {
    return { ...buildStatus(scope, row.count, now, env), allowed: true };
  }

  // 上限到達: 更新は発火していない。現在値を読み出して残回数 0 を返す。
  const used = await readUsed(db, clientId, scope, day);
  return { ...buildStatus(scope, used, now, env), allowed: false };
}

/** 消費せずに現在のレート制限状況を読み出す（GET /rate-limits 用, #17 / #106）。 */
export async function peekRateLimit(
  db: Db,
  clientId: string,
  scope: RateScope,
  now: Date = new Date(),
  env?: RateLimitEnv,
): Promise<RateLimitStatus> {
  if (isRateLimitAllowlisted(clientId, env)) {
    return buildStatus(scope, 0, now, env);
  }
  const used = await readUsed(db, clientId, scope, jstDayKey(now));
  return buildStatus(scope, used, now, env);
}

/** 当日（JST）の使用回数を読み出す。レコードが無ければ 0。 */
async function readUsed(db: Db, clientId: string, scope: RateScope, day: string): Promise<number> {
  const [row] = await db
    .select({ count: rateLimits.count })
    .from(rateLimits)
    .where(
      and(eq(rateLimits.clientId, clientId), eq(rateLimits.scope, scope), eq(rateLimits.day, day)),
    );
  return row?.count ?? 0;
}
