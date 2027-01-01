import { eq } from "drizzle-orm";
import { getDb } from "../db/client";
import { plans } from "../db/schema";
import type { Bindings } from "../env";
import {
  AGENT_CLIENT_ID_HEADER,
  type AgentNamespace,
  CHAT_ACCESS_EXPIRES_HEADER,
  CHAT_ACCESS_TTL_SEC,
  chatAccessCookieName,
  verifyChatAccessRequest,
  verifySignedClientIdCookie,
} from "./chat-access-token";

export interface PlanOwnerLookup {
  findPlanOwner(planId: string): Promise<string | null>;
}

function defaultOwnerLookup(env: Bindings): PlanOwnerLookup {
  const db = getDb(env);
  return {
    async findPlanOwner(planId: string): Promise<string | null> {
      const [row] = await db
        .select({ clientId: plans.clientId })
        .from(plans)
        .where(eq(plans.id, planId));
      return row?.clientId ?? null;
    },
  };
}

/**
 * Worker エントリの統一認可ゲート（#108）。
 *
 * - `travel-agent` / `travel-chat-agent`: 短命アクセストークン + 署名付き `cid` Cookie + `plans.clientId` 所有者確認
 * - `travel-planning-agent`: 署名付き `cid` Cookie + `plans.clientId` 所有者確認（アクセストークン Cookie が存在する場合は併せて検証）
 *
 * 認可を通った場合は外部注入を防ぐため、検証済みの `AGENT_CLIENT_ID_HEADER` と
 * `CHAT_ACCESS_EXPIRES_HEADER` を必ず上書きした Request を返す。
 */
export async function authorizeAgentRequest(
  request: Request,
  env: Pick<Bindings, "CHAT_ACCESS_SECRET" | "COOKIE_SECRET" | "DB">,
  route: { namespace: AgentNamespace; planId: string },
  options: {
    nowSec?: number;
    lookup?: PlanOwnerLookup;
  } = {},
): Promise<Request | Response> {
  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  const lookup = options.lookup ?? defaultOwnerLookup(env as Bindings);
  const { namespace, planId } = route;

  let clientId: string;
  let expiresAtSec: number;

  if (namespace === "travel-planning-agent") {
    const cookieHeader = request.headers.get("cookie") ?? "";
    const hasAccessCookie = cookieHeader.includes(`${chatAccessCookieName(planId)}=`);
    if (hasAccessCookie) {
      const verified = await verifyChatAccessRequest(
        request,
        { chatAccess: env.CHAT_ACCESS_SECRET, cookie: env.COOKIE_SECRET },
        planId,
        nowSec,
      );
      if (!verified.valid) return new Response("agent access denied", { status: 401 });
      clientId = verified.payload.clientId;
      expiresAtSec = verified.payload.exp;
    } else {
      const signedClientId = await verifySignedClientIdCookie(request, env.COOKIE_SECRET);
      if (!signedClientId) return new Response("agent access denied", { status: 401 });
      clientId = signedClientId;
      expiresAtSec = nowSec + CHAT_ACCESS_TTL_SEC;
    }
  } else {
    const verified = await verifyChatAccessRequest(
      request,
      { chatAccess: env.CHAT_ACCESS_SECRET, cookie: env.COOKIE_SECRET },
      planId,
      nowSec,
    );
    if (!verified.valid) return new Response("chat access denied", { status: 401 });
    clientId = verified.payload.clientId;
    expiresAtSec = verified.payload.exp;
  }

  const ownerClientId = await lookup.findPlanOwner(planId);
  if (!ownerClientId) return new Response("plan not found", { status: 404 });
  if (ownerClientId !== clientId) {
    return new Response("agent access denied", { status: 403 });
  }

  const headers = new Headers(request.headers);
  headers.set(AGENT_CLIENT_ID_HEADER, clientId);
  headers.set(CHAT_ACCESS_EXPIRES_HEADER, String(expiresAtSec));
  return new Request(request, { headers });
}
