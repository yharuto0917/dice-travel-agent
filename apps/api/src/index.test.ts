import { serializeSigned } from "hono/utils/cookie";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Bindings } from "./env";

const { routeAgentRequestMock, dbRowsRef, dbQuerySpy } = vi.hoisted(() => ({
  routeAgentRequestMock: vi.fn(),
  dbRowsRef: { rows: [] as Array<{ clientId: string }> },
  dbQuerySpy: vi.fn(),
}));

vi.mock("agents", () => ({
  Agent: class {},
  callable: () => () => {},
  routeAgentRequest: routeAgentRequestMock,
}));

vi.mock("@cloudflare/ai-chat", () => ({
  AIChatAgent: class {},
}));

vi.mock("./agents/travel-planning-agent", () => ({
  TravelPlanningAgent: class {},
}));

vi.mock("./agents/travel-chat-agent", () => ({
  TravelChatAgent: class {},
}));

vi.mock("./db/client", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: (...args: unknown[]) => {
          dbQuerySpy(...args);
          return Promise.resolve(dbRowsRef.rows);
        },
      }),
    }),
  }),
}));

import worker from "./index";

const COOKIE_SECRET = "test-cookie-secret";
const WEB_ORIGIN = "https://dice-travel-agent.yharuto.dev";
const CTX = {} as ExecutionContext;

function makeEnv(overrides: Partial<Bindings> = {}): Bindings {
  return {
    COOKIE_SECRET,
    CHAT_ACCESS_SECRET: "test-chat-secret",
    WEB_ORIGIN,
    ...overrides,
  } as Bindings;
}

async function signedCidCookie(clientId: string): Promise<string> {
  return (await serializeSigned("cid", clientId, COOKIE_SECRET)).split(";")[0] ?? "";
}

describe("Worker fetch gate for TravelPlanningAgent", () => {
  beforeEach(() => {
    routeAgentRequestMock.mockReset();
    routeAgentRequestMock.mockResolvedValue(new Response("routed", { status: 200 }));
    dbRowsRef.rows = [{ clientId: "owner-client" }];
    dbQuerySpy.mockReset();
  });

  it("OPTIONS プリフライトは認可前に 204 と CORS ヘッダを返す", async () => {
    const req = new Request("https://api.example.com/agents/travel-planning-agent/plan-1", {
      method: "OPTIONS",
      headers: { Origin: WEB_ORIGIN },
    });
    const res = await worker.fetch(req, makeEnv(), CTX);
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(WEB_ORIGIN);
    expect(res.headers.get("Access-Control-Allow-Credentials")).toBe("true");
    expect(routeAgentRequestMock).not.toHaveBeenCalled();
    expect(dbQuerySpy).not.toHaveBeenCalled();
  });

  it("不正な planId は 404（CORS 付き）で拒否し DO へ渡さない", async () => {
    const req = new Request("https://api.example.com/agents/travel-planning-agent/bad.id", {
      headers: { Origin: WEB_ORIGIN },
    });
    const res = await worker.fetch(req, makeEnv(), CTX);
    expect(res.status).toBe(404);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(WEB_ORIGIN);
    expect(routeAgentRequestMock).not.toHaveBeenCalled();
    expect(dbQuerySpy).not.toHaveBeenCalled();
  });

  it("cid Cookie が無い接続は D1 を参照せず 401 で拒否する", async () => {
    const req = new Request("https://api.example.com/agents/travel-planning-agent/plan-1", {
      headers: { Upgrade: "websocket", Origin: WEB_ORIGIN },
    });
    const res = await worker.fetch(req, makeEnv(), CTX);
    expect(res.status).toBe(401);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(WEB_ORIGIN);
    expect(routeAgentRequestMock).not.toHaveBeenCalled();
    expect(dbQuerySpy).not.toHaveBeenCalled();
  });

  it("改竄された cid Cookie は 401 で拒否し、存在しない計画の有無を漏らさない", async () => {
    dbRowsRef.rows = [];
    const req = new Request("https://api.example.com/agents/travel-planning-agent/nonexistent", {
      headers: {
        Upgrade: "websocket",
        Origin: WEB_ORIGIN,
        Cookie: "cid=owner-client.forgedsig",
      },
    });
    const res = await worker.fetch(req, makeEnv(), CTX);
    expect(res.status).toBe(401);
    expect(routeAgentRequestMock).not.toHaveBeenCalled();
    expect(dbQuerySpy).not.toHaveBeenCalled();
  });

  it("WebSocket upgrade で許可外 Origin は正当な cid があっても 403 で拒否する（CSWSH 対策）", async () => {
    const cookie = await signedCidCookie("owner-client");
    const req = new Request("https://api.example.com/agents/travel-planning-agent/plan-1", {
      headers: {
        Upgrade: "websocket",
        Origin: "https://evil.example.com",
        Cookie: cookie,
      },
    });
    const res = await worker.fetch(req, makeEnv(), CTX);
    expect(res.status).toBe(403);
    expect(routeAgentRequestMock).not.toHaveBeenCalled();
    expect(dbQuerySpy).not.toHaveBeenCalled();
  });

  it("WebSocket upgrade で Origin が欠落している場合は 403 で拒否する", async () => {
    const cookie = await signedCidCookie("owner-client");
    const req = new Request("https://api.example.com/agents/travel-planning-agent/plan-1", {
      headers: {
        Upgrade: "websocket",
        Cookie: cookie,
      },
    });
    const res = await worker.fetch(req, makeEnv(), CTX);
    expect(res.status).toBe(403);
    expect(routeAgentRequestMock).not.toHaveBeenCalled();
    expect(dbQuerySpy).not.toHaveBeenCalled();
  });

  it("別クライアントの正当な cid Cookie は所有者不一致で 403 を返す", async () => {
    const cookie = await signedCidCookie("other-client");
    const req = new Request("https://api.example.com/agents/travel-planning-agent/plan-1", {
      headers: {
        Upgrade: "websocket",
        Origin: WEB_ORIGIN,
        Cookie: cookie,
      },
    });
    const res = await worker.fetch(req, makeEnv(), CTX);
    expect(res.status).toBe(403);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(WEB_ORIGIN);
    expect(routeAgentRequestMock).not.toHaveBeenCalled();
    expect(dbQuerySpy).toHaveBeenCalledTimes(1);
  });

  it("正当な cid でも計画が存在しなければ 404 を返す", async () => {
    dbRowsRef.rows = [];
    const cookie = await signedCidCookie("owner-client");
    const req = new Request("https://api.example.com/agents/travel-planning-agent/missing-plan", {
      headers: {
        Upgrade: "websocket",
        Origin: WEB_ORIGIN,
        Cookie: cookie,
      },
    });
    const res = await worker.fetch(req, makeEnv(), CTX);
    expect(res.status).toBe(404);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(WEB_ORIGIN);
    expect(routeAgentRequestMock).not.toHaveBeenCalled();
  });

  it("二重スラッシュ経路（/agents//travel-planning-agent/{planId}）もゲートで捕捉して拒否する", async () => {
    const req = new Request("https://api.example.com/agents//travel-planning-agent/plan-1", {
      headers: { Upgrade: "websocket", Origin: WEB_ORIGIN },
    });
    const res = await worker.fetch(req, makeEnv(), CTX);
    expect(res.status).toBe(401);
    expect(routeAgentRequestMock).not.toHaveBeenCalled();
  });

  it("所有者本人の正当な cid と許可 Origin なら routeAgentRequest へ通す", async () => {
    const cookie = await signedCidCookie("owner-client");
    const req = new Request("https://api.example.com/agents/travel-planning-agent/plan-1", {
      headers: {
        Upgrade: "websocket",
        Origin: WEB_ORIGIN,
        Cookie: cookie,
      },
    });
    const res = await worker.fetch(req, makeEnv(), CTX);
    expect(res.status).toBe(200);
    expect(routeAgentRequestMock).toHaveBeenCalledTimes(1);
    expect(dbQuerySpy).toHaveBeenCalledTimes(1);
  });
});
