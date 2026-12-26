/**
 * CORS の許可判定とヘッダ組み立て（#6 / #20 / #106）。
 *
 * Hono 配下のルートと `/agents/*`（Agents SDK が処理するため Hono を経由しない）の
 * 双方から使う。許可リストが二重管理になると、片方だけ通って CORS で落ちる。
 */

import type { Bindings } from "../env";

/** CORS 判定に必要な環境変数サブセット。 */
export type CorsEnv = Pick<Bindings, "WEB_ORIGIN" | "CORS_ALLOWED_ORIGINS">;

/** 開発時に許可するフロントのオリジン（本番・stg は WEB_ORIGIN / CORS_ALLOWED_ORIGINS で指定）。 */
export const DEV_ORIGINS = [
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://localhost:8787",
  "http://localhost:8788",
  "http://localhost:8789",
];

/**
 * 設定値（WEB_ORIGIN / CORS_ALLOWED_ORIGINS の各要素）をオリジン文字列へ正規化する。
 * 前後空白と末尾スラッシュを取り除き、パス・認証情報を持たない有効な http(s) オリジンのみ採用する。
 * ワイルドカード `*` や不正 URL は無視し、意図しない許可拡大を防ぐ。
 */
function normalizeConfiguredOrigin(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * 環境変数と開発用既定値から CORS 許可オリジン集合を解決する純粋関数（#106）。
 *
 * - `DEV_ORIGINS`: ローカル開発用オリジンを常に含む
 * - `WEB_ORIGIN`: 環境の主フロントオリジン（空白・末尾スラッシュを正規化）
 * - `CORS_ALLOWED_ORIGINS`: カンマ区切りの追加許可オリジン（任意）
 */
export function resolveAllowedOrigins(env: CorsEnv): ReadonlySet<string> {
  const allowed = new Set<string>(DEV_ORIGINS);
  if (env.WEB_ORIGIN) {
    const normalized = normalizeConfiguredOrigin(env.WEB_ORIGIN);
    if (normalized) allowed.add(normalized);
  }
  if (env.CORS_ALLOWED_ORIGINS) {
    for (const entry of env.CORS_ALLOWED_ORIGINS.split(",")) {
      const normalized = normalizeConfiguredOrigin(entry);
      if (normalized) allowed.add(normalized);
    }
  }
  return allowed;
}

/** 資格情報付きリクエストを許可するオリジンか（リクエストの Origin ヘッダと厳密比較する）。 */
export function isAllowedOrigin(origin: string, env: CorsEnv): boolean {
  return resolveAllowedOrigins(env).has(origin);
}

/**
 * `/agents/*` に付ける CORS ヘッダ。許可外オリジン・非ブラウザからの呼び出しでは undefined。
 *
 * Agents SDK の `cors: true` は `Access-Control-Allow-Origin: *` を返すが、ワイルドカードは
 * `credentials: "include"` のリクエストではブラウザに拒否される。接続許可 Cookie を送るには
 * オリジンをそのまま返し、`Access-Control-Allow-Credentials` を添える必要がある。
 * 許可外には何も付けない（= ブラウザ側で遮断させる）。
 */
export function agentCorsHeaders(
  request: Request,
  env: CorsEnv,
): Record<string, string> | undefined {
  const origin = request.headers.get("origin");
  if (!origin || !isAllowedOrigin(origin, env)) return undefined;
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS",
    // 資格情報付きでは "*" がワイルドカードとして解釈されないため、実際に使う値を列挙する。
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

/** レスポンスへ CORS ヘッダを付け直す（ヘッダ未確定＝許可外ならそのまま返す）。 */
export function withCors(
  response: Response,
  headers: Record<string, string> | undefined,
): Response {
  if (!headers) return response;
  const next = new Response(response.body, response);
  for (const [key, value] of Object.entries(headers)) next.headers.set(key, value);
  return next;
}
