import { serialize, serializeSigned } from "hono/utils/cookie";
import { describe, expect, it } from "vitest";
import { authorizeAgentRequest } from "./agent-auth";
import {
  AGENT_CLIENT_ID_HEADER,
  CHAT_ACCESS_EXPIRES_HEADER,
  CHAT_ACCESS_TTL_SEC,
  chatAccessCookieName,
  chatAccessCookiePath,
  parseAgentRoute,
  signChatAccessToken,
} from "./chat-access-token";

const CHAT_SECRET = "test-chat-secret";
const COOKIE_SECRET = "test-cookie-secret";
const NOW = 1_800_000_000;

const fakeEnv = {
  CHAT_ACCESS_SECRET: CHAT_SECRET,
  COOKIE_SECRET,
  DB: {} as D1Database,
};

async function buildAuthorizedHeaders(planId: string, clientId: string, nowSec = NOW) {
  const { token } = await signChatAccessToken(CHAT_SECRET, { planId, clientId }, nowSec);
  const access = serialize(chatAccessCookieName(planId), token).split(";")[0];
  const cid = (await serializeSigned("cid", clientId, COOKIE_SECRET)).split(";")[0];
  return { cookie: `${access}; ${cid}` };
}

describe("parseAgentRoute / chatAccessCookiePath", () => {
  it("3 つの Agent namespace を空セグメント迂回込みで正確に判定する", () => {
    expect(parseAgentRoute("/agents/travel-agent/plan-1")).toEqual({
      namespace: "travel-agent",
      planId: "plan-1",
    });
    expect(parseAgentRoute("/agents//travel-agent/plan-1/get-messages")).toEqual({
      namespace: "travel-agent",
      planId: "plan-1",
    });
    expect(parseAgentRoute("/agents/travel-chat-agent/plan-2")).toEqual({
      namespace: "travel-chat-agent",
      planId: "plan-2",
    });
    expect(parseAgentRoute("/agents/travel-planning-agent/plan-3")).toEqual({
      namespace: "travel-planning-agent",
      planId: "plan-3",
    });
    expect(parseAgentRoute("/agents/travel-agent/bad.plan")).toEqual({
      namespace: "travel-agent",
      planId: null,
    });
    expect(parseAgentRoute("/plans/plan-1")).toBeNull();
  });

  it("chatAccessCookiePath は統合 DO・チャット DO・計画生成 DO の全経路へ届く /agents を返す", () => {
    expect(chatAccessCookiePath("plan-1")).toBe("/agents");
  });
});

describe("authorizeAgentRequest（統一認可ゲート）", () => {
  const lookup = {
    findPlanOwner: async (planId: string) => (planId === "plan-1" ? "owner-1" : null),
  };

  it("統合 DO (travel-agent) でトークン・cid・所有者が一致すれば検証済みヘッダを上書き付与する", async () => {
    const headers = await buildAuthorizedHeaders("plan-1", "owner-1");
    const req = new Request("https://api.example.com/agents/travel-agent/plan-1", {
      headers: {
        ...headers,
        // 外部から偽装ヘッダを注入しても上書きされること
        [AGENT_CLIENT_ID_HEADER]: "spoofed-client",
        [CHAT_ACCESS_EXPIRES_HEADER]: "9999999999",
      },
    });

    const result = await authorizeAgentRequest(
      req,
      fakeEnv,
      { namespace: "travel-agent", planId: "plan-1" },
      { nowSec: NOW, lookup },
    );

    expect(result).toBeInstanceOf(Request);
    if (!(result instanceof Request)) return;
    expect(result.headers.get(AGENT_CLIENT_ID_HEADER)).toBe("owner-1");
    expect(result.headers.get(CHAT_ACCESS_EXPIRES_HEADER)).toBe(String(NOW + CHAT_ACCESS_TTL_SEC));
  });

  it("統合 DO でアクセストークンが無い場合は 401 で拒否する", async () => {
    const cid = (await serializeSigned("cid", "owner-1", COOKIE_SECRET)).split(";")[0] ?? "";
    const req = new Request("https://api.example.com/agents/travel-agent/plan-1", {
      headers: { cookie: cid },
    });

    const result = await authorizeAgentRequest(
      req,
      fakeEnv,
      { namespace: "travel-agent", planId: "plan-1" },
      { nowSec: NOW, lookup },
    );

    expect(result).toBeInstanceOf(Response);
    if (!(result instanceof Response)) return;
    expect(result.status).toBe(401);
  });

  it("他人の planId に接続しようとした場合は 403 で拒否する", async () => {
    const headers = await buildAuthorizedHeaders("plan-1", "other-user");
    const req = new Request("https://api.example.com/agents/travel-agent/plan-1", { headers });

    const result = await authorizeAgentRequest(
      req,
      fakeEnv,
      { namespace: "travel-agent", planId: "plan-1" },
      { nowSec: NOW, lookup },
    );

    expect(result).toBeInstanceOf(Response);
    if (!(result instanceof Response)) return;
    expect(result.status).toBe(403);
  });

  it("存在しない planId は 404 で拒否する", async () => {
    const headers = await buildAuthorizedHeaders("missing-plan", "owner-1");
    const req = new Request("https://api.example.com/agents/travel-agent/missing-plan", {
      headers,
    });

    const result = await authorizeAgentRequest(
      req,
      fakeEnv,
      { namespace: "travel-agent", planId: "missing-plan" },
      { nowSec: NOW, lookup },
    );

    expect(result).toBeInstanceOf(Response);
    if (!(result instanceof Response)) return;
    expect(result.status).toBe(404);
  });

  it("travel-planning-agent は署名付き cid + 所有者一致を強制し、未認可接続を 401 で拒否する", async () => {
    const unauthReq = new Request("https://api.example.com/agents/travel-planning-agent/plan-1");
    const denied = await authorizeAgentRequest(
      unauthReq,
      fakeEnv,
      { namespace: "travel-planning-agent", planId: "plan-1" },
      { nowSec: NOW, lookup },
    );
    expect(denied).toBeInstanceOf(Response);
    expect((denied as Response).status).toBe(401);

    const cid = (await serializeSigned("cid", "owner-1", COOKIE_SECRET)).split(";")[0] ?? "";
    const authReq = new Request("https://api.example.com/agents/travel-planning-agent/plan-1", {
      headers: { cookie: cid },
    });
    const allowed = await authorizeAgentRequest(
      authReq,
      fakeEnv,
      { namespace: "travel-planning-agent", planId: "plan-1" },
      { nowSec: NOW, lookup },
    );
    expect(allowed).toBeInstanceOf(Request);
    expect((allowed as Request).headers.get(AGENT_CLIENT_ID_HEADER)).toBe("owner-1");
  });
});
