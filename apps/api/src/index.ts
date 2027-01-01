import type { RateLimitsResponse } from "@repo/shared";
import { routeAgentRequest } from "agents";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { getDb } from "./db/client";
import type { AppEnv, Bindings } from "./env";
import { authorizeAgentRequest } from "./lib/agent-auth";
import { parseAgentRoute } from "./lib/chat-access-token";
import { agentCorsHeaders, isAllowedOrigin, withCors } from "./lib/cors";
import { peekRateLimit } from "./lib/rate-limit";
import { clientId } from "./middleware/client-id";
import assetsRoute from "./routes/assets";
import plansRoute from "./routes/plans";

// Durable Object クラスを Worker のエントリから re-export する（wrangler が DO として登録）。
export { TravelAgent } from "./agents/travel-agent";
export { TravelChatAgent } from "./agents/travel-chat-agent";
export { TravelPlanningAgent } from "./agents/travel-planning-agent";

const app = new Hono<AppEnv>({ strict: false });

// 資格情報付き fetch（credentials: "include"）で Cookie を送受信できるよう
// 許可オリジンを明示し、credentials を有効化する（ワイルドカードは使えない）。
app.use(
  "*",
  cors({
    origin: (origin, c) => (isAllowedOrigin(origin, c.env) ? origin : undefined),
    credentials: true,
  }),
);

// 静的・生成アセット配信（Cookie 付与不要、immutable キャッシュを汚さない）
app.route("/assets", assetsRoute);

// 全ルートで匿名クライアントIDを解決（無ければ発行）する。
app.use("*", clientId);

app.route("/plans", plansRoute);

app.get("/", (c) => c.text("Dice Travel Agent API is running!"));
app.get("/health", (c) => c.json({ ok: true }));

/** 現在のクライアント識別子を返す（Cookie 発行の確認・フロント初期化用）。 */
app.get("/me", (c) => c.json({ clientId: c.get("clientId") }));

/**
 * 当日（JST）のスコープ別レート制限の残回数・リセット時刻を返す（#17）。
 * フロントの残回数表示・超過案内に使う。カウンタは消費しない。
 */
app.get("/rate-limits", async (c) => {
  const db = getDb(c.env);
  const id = c.get("clientId");
  const now = new Date();
  const [plan, chat] = await Promise.all([
    peekRateLimit(db, id, "plan", now, c.env),
    peekRateLimit(db, id, "chat", now, c.env),
  ]);
  return c.json({ plan, chat } satisfies RateLimitsResponse);
});

export type AppType = typeof app;

/**
 * Worker エントリ。`/agents/*` は統一認可ゲート（#108）を通してから Agents SDK の
 * ルーティングへ、それ以外は既存の Hono アプリ（CORS・clientId ミドルウェア込み）へフォールバックする。
 *
 * 保護対象（`travel-agent`, `travel-chat-agent`, `travel-planning-agent`）の経路判定は
 * partyserver と同じセグメント分解（{@link parseAgentRoute}）で行い、空セグメントによる
 * ゲート迂回を防ぐ。
 */
export default {
  async fetch(request: Request, env: Bindings, ctx: ExecutionContext): Promise<Response> {
    const pathname = new URL(request.url).pathname;
    const corsHeaders = agentCorsHeaders(request, env);

    const agentRoute = parseAgentRoute(pathname);
    if (agentRoute) {
      // プリフライトは Cookie を運ばないため一律 204 で応答する（存在有無は漏らさない）。
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: corsHeaders });
      }

      if (!agentRoute.planId) {
        return withCors(new Response("plan not found", { status: 404 }), corsHeaders);
      }

      const authorized = await authorizeAgentRequest(request, env, {
        namespace: agentRoute.namespace,
        planId: agentRoute.planId,
      });
      if (authorized instanceof Response) return withCors(authorized, corsHeaders);
      request = authorized;
    }
    return (
      (await routeAgentRequest(request, env, { cors: corsHeaders })) ?? app.fetch(request, env, ctx)
    );
  },
} satisfies ExportedHandler<Bindings>;
