/**
 * 計画生成 Agent（`/agents/travel-planning-agent/{planId}`）の経路判定と Cookie 検証。
 *
 * TravelPlanningAgent は WebSocket / HTTP で直接公開されるため Hono の `clientId`
 * ミドルウェアを経由しない。Worker エントリで経路を判定し、署名付き `cid` Cookie と
 * WebSocket upgrade 時の `Origin`、および D1 上の `plans.clientId` 所有権を突き合わせる。
 */

import { parseSigned } from "hono/utils/cookie";
import { CLIENT_ID_COOKIE } from "../middleware/client-id";
import { PLAN_ID_PATTERN } from "./chat-access-token";

/** Agents SDK のルーティング接頭辞（`routeAgentRequest` の既定）。 */
const AGENT_ROUTE_PREFIX = "agents";

/** `camelCaseToKebabCase("TravelPlanningAgent")` と一致する namespace。 */
const PLANNING_AGENT_NAMESPACE = "travel-planning-agent";

/**
 * Planning Agent 宛のリクエストなら planId を返す（違えば null）。
 *
 * `chatAgentPlanIdFromPath` と同じく、partyserver の振り分けと同じ
 * `pathname.split("/").filter(Boolean)` でセグメント分解する。
 * 前方一致（`startsWith`）だと `/agents//travel-planning-agent/{planId}` 等の
 * 二重スラッシュ経路がゲートを素通りして DO へ到達してしまう。
 */
export function planningAgentPlanIdFromPath(pathname: string): string | null {
  const parts = pathname.split("/").filter(Boolean);
  if (parts[0] !== AGENT_ROUTE_PREFIX || parts[1] !== PLANNING_AGENT_NAMESPACE) return null;
  const planId = parts[2];
  if (!planId || !PLAN_ID_PATTERN.test(planId)) return null;
  return planId;
}

/** Planning Agent 宛（planId の妥当性は問わない）かどうか。不正な planId を 404 で返すのに使う。 */
export function isPlanningAgentPath(pathname: string): boolean {
  const parts = pathname.split("/").filter(Boolean);
  return parts[0] === AGENT_ROUTE_PREFIX && parts[1] === PLANNING_AGENT_NAMESPACE;
}

/** WebSocket upgrade リクエストかどうか。CSWSH 対策の Origin 検証対象を判定する。 */
export function isWebSocketUpgrade(request: Request): boolean {
  return request.headers.get("upgrade")?.toLowerCase() === "websocket";
}

/**
 * リクエストの署名付き `cid` Cookie を検証し、正当な clientId を返す（欠落・改竄は null）。
 * `COOKIE_SECRET` 未設定時は設定漏れを黙殺せず例外にする。
 */
export async function verifyPlanningAccessCookie(
  request: Request,
  cookieSecret: string,
): Promise<string | null> {
  if (!cookieSecret) throw new Error("COOKIE_SECRET is not configured");

  const cookieHeader = request.headers.get("cookie") ?? "";
  const signed = await parseSigned(cookieHeader, cookieSecret, CLIENT_ID_COOKIE);
  const currentClientId = signed[CLIENT_ID_COOKIE];
  if (typeof currentClientId !== "string" || currentClientId.length === 0) return null;
  return currentClientId;
}
