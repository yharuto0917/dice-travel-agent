import type { RateLimitStatus, RateScope } from "@repo/shared";
import { and, eq, inArray } from "drizzle-orm";
import type { getDb } from "../db/client";
import { rateLimits } from "../db/schema";

/**
 * スコープ別の1日あたり上限（Cookie 単位, #17）。
 * - plan: 計画生成は 2回/日
 * - chat: 常駐チャットは 20回/日
 */
export const RATE_LIMITS: Record<RateScope, number> = {
  plan: 2,
  chat: 20,
};

/**
 * スコープ別の1日あたり上限（ハッシュ化IP単位）。
 * 同一 NAT 配下の複数ユーザーを締め出さず、Cookie 破棄による無制限迂回を防ぐ。
 * - plan: 6回/日
 * - chat: 60回/日
 */
export const IP_RATE_LIMITS: Record<RateScope, number> = {
  plan: 6,
  chat: 60,
};

/**
 * 認可ゲートが算出したクライアントIPハッシュを Agent へ渡す内部ヘッダ。
 * 外部から同名ヘッダが送られても認可ゲートで必ず上書きする。
 */
export const CLIENT_IP_HASH_HEADER = "x-tabidice-client-ip-hash";

/** ローカル開発等で `cf-connecting-ip` が無いときの安全なフォールバック値。 */
export const LOCAL_CLIENT_IP_FALLBACK = "local";

/** Cookie 署名と鍵用途を分離するための HMAC ドメイン接頭辞。 */
const IP_HASH_DOMAIN_PREFIX = "ip-rate-limit:";

/** JST（UTC+9）。日次リセットの境界はこのオフセットで判定する。 */
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

type Db = ReturnType<typeof getDb>;

/** デュアルキー制限の入力キー。生の IP は受け取らず、HMAC ハッシュのみ扱う。 */
export interface RateLimitKeys {
  clientId: string;
  clientIpHash: string;
}

/**
 * `cf-connecting-ip` のみを信頼してクライアントIP文字列を取り出す。
 * ローカル開発などでヘッダが欠如している場合は安全なフォールバックへ倒す。
 */
export function extractClientIp(cfConnectingIp: string | null | undefined): string {
  const trimmed = cfConnectingIp?.trim();
  return trimmed ? trimmed : LOCAL_CLIENT_IP_FALLBACK;
}

/**
 * クライアントIPからソルト付き HMAC-SHA256 ハッシュ（小文字hex）を導出する。
 * D1 やログに生の IP アドレスを一切保存しないために使う。
 */
export async function hashClientIp(
  secret: string,
  cfConnectingIp: string | null | undefined,
): Promise<string> {
  if (!secret) {
    throw new Error("COOKIE_SECRET is not configured");
  }
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const normalizedIp = extractClientIp(cfConnectingIp);
  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(`${IP_HASH_DOMAIN_PREFIX}${normalizedIp}`),
  );
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Cookie バケットの D1 キー（`cid:<clientId>`）。 */
export function cidBucketKey(clientId: string): string {
  return `cid:${clientId}`;
}

/** ハッシュ化 IP バケットの D1 キー（`ip:<hmac>`）。 */
export function ipBucketKey(clientIpHash: string): string {
  return `ip:${clientIpHash}`;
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
  limit: number = RATE_LIMITS[scope],
): RateLimitStatus {
  return {
    scope,
    limit,
    used,
    remaining: Math.max(0, limit - used),
    resetAt: nextResetAt(now),
  };
}

/** Cookie バケットと IP バケットのうち、より制約が厳しい（残回数が少ない）方を返す。 */
export function pickTighterStatus(
  cidStatus: RateLimitStatus,
  ipStatus: RateLimitStatus,
): RateLimitStatus {
  return ipStatus.remaining < cidStatus.remaining ? ipStatus : cidStatus;
}

/** 消費判定の結果。`allowed=false` のとき呼び出し側は 429 を返す。 */
export type RateLimitResult = RateLimitStatus & { allowed: boolean };

/**
 * Cookie（`cid:<clientId>`）とハッシュ化 IP（`ip:<hmac>`）の2バケットを
 * 単一の D1 バッチ（トランザクション）で原子的に検証・消費する（#17）。
 *
 * CTE 内で両バケットの現在値を同時に確認し、双方が上限未満のときだけ両行を
 * +1 する。片方でも上限到達済みなら 0 行更新となり、拒否されたリクエストで
 * どちらのカウンタも膨張（ドリフト）しない。
 */
export async function consumeRateLimit(
  db: Db,
  keys: RateLimitKeys,
  scope: RateScope,
  now: Date = new Date(),
): Promise<RateLimitResult> {
  const cidKey = cidBucketKey(keys.clientId);
  const ipKey = ipBucketKey(keys.clientIpHash);
  const cidLimit = RATE_LIMITS[scope];
  const ipLimit = IP_RATE_LIMITS[scope];
  const day = jstDayKey(now);
  const updatedAt = now.toISOString();

  const consumeStmt = db.$client
    .prepare(
      `WITH current_counts AS (
         SELECT
           COALESCE((SELECT count FROM rate_limits WHERE client_id = ? AND scope = ? AND day = ?), 0) AS cid_count,
           COALESCE((SELECT count FROM rate_limits WHERE client_id = ? AND scope = ? AND day = ?), 0) AS ip_count
       ),
       candidates(client_id) AS (
         SELECT ? FROM current_counts WHERE cid_count < ? AND ip_count < ?
         UNION ALL
         SELECT ? FROM current_counts WHERE cid_count < ? AND ip_count < ?
       )
       INSERT INTO rate_limits (client_id, scope, day, count, updated_at)
       SELECT client_id, ?, ?, 1, ?
       FROM candidates
       WHERE true
       ON CONFLICT (client_id, scope, day) DO UPDATE
         SET count = rate_limits.count + 1, updated_at = excluded.updated_at
       RETURNING client_id, count`,
    )
    .bind(
      cidKey,
      scope,
      day,
      ipKey,
      scope,
      day,
      cidKey,
      cidLimit,
      ipLimit,
      ipKey,
      cidLimit,
      ipLimit,
      scope,
      day,
      updatedAt,
    );

  const readStmt = db.$client
    .prepare(
      `SELECT client_id, count
       FROM rate_limits
       WHERE client_id IN (?, ?) AND scope = ? AND day = ?`,
    )
    .bind(cidKey, ipKey, scope, day);

  const [consumeRes, readRes] = await db.$client.batch<{ client_id: string; count: number }>([
    consumeStmt,
    readStmt,
  ]);

  const updatedRows = consumeRes?.results ?? [];
  const currentRows = readRes?.results ?? [];
  const allowed = updatedRows.length === 2;

  const cidUsed = currentRows.find((r) => r.client_id === cidKey)?.count ?? 0;
  const ipUsed = currentRows.find((r) => r.client_id === ipKey)?.count ?? 0;

  const cidStatus = buildStatus(scope, cidUsed, now, cidLimit);
  const ipStatus = buildStatus(scope, ipUsed, now, ipLimit);

  return { ...pickTighterStatus(cidStatus, ipStatus), allowed };
}

/** 消費せずに現在のレート制限状況（Cookie と IP の厳しい方）を読み出す（GET /rate-limits 用, #17）。 */
export async function peekRateLimit(
  db: Db,
  keys: RateLimitKeys,
  scope: RateScope,
  now: Date = new Date(),
): Promise<RateLimitStatus> {
  const cidKey = cidBucketKey(keys.clientId);
  const ipKey = ipBucketKey(keys.clientIpHash);
  const day = jstDayKey(now);

  const rows = await db
    .select({ clientId: rateLimits.clientId, count: rateLimits.count })
    .from(rateLimits)
    .where(
      and(
        inArray(rateLimits.clientId, [cidKey, ipKey]),
        eq(rateLimits.scope, scope),
        eq(rateLimits.day, day),
      ),
    );

  const cidUsed = rows.find((r) => r.clientId === cidKey)?.count ?? 0;
  const ipUsed = rows.find((r) => r.clientId === ipKey)?.count ?? 0;

  const cidStatus = buildStatus(scope, cidUsed, now, RATE_LIMITS[scope]);
  const ipStatus = buildStatus(scope, ipUsed, now, IP_RATE_LIMITS[scope]);
  return pickTighterStatus(cidStatus, ipStatus);
}
