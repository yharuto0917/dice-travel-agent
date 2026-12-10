import { serializeSigned } from "hono/utils/cookie";
import { describe, expect, it } from "vitest";
import {
  isPlanningAgentPath,
  isWebSocketUpgrade,
  planningAgentPlanIdFromPath,
  verifyPlanningAccessCookie,
} from "./planning-access";

const COOKIE_SECRET = "test-cookie-secret";

describe("planningAgentPlanIdFromPath / isPlanningAgentPath", () => {
  it("Planning Agent 宛の経路から planId を取り出す", () => {
    expect(planningAgentPlanIdFromPath("/agents/travel-planning-agent/plan-1")).toBe("plan-1");
    expect(planningAgentPlanIdFromPath("/agents/travel-planning-agent/plan_1-abc/status")).toBe(
      "plan_1-abc",
    );
    expect(isPlanningAgentPath("/agents/travel-planning-agent/plan-1")).toBe(true);
  });

  it("空セグメントを挟んだ二重スラッシュ経路でも同じ planId を返す（認可ゲートの迂回を防ぐ）", () => {
    expect(planningAgentPlanIdFromPath("/agents//travel-planning-agent/plan-1")).toBe("plan-1");
    expect(planningAgentPlanIdFromPath("//agents/travel-planning-agent/plan-1")).toBe("plan-1");
    expect(planningAgentPlanIdFromPath("/agents/travel-planning-agent//plan-1")).toBe("plan-1");
    expect(isPlanningAgentPath("/agents//travel-planning-agent/plan-1")).toBe(true);
    expect(isPlanningAgentPath("//agents/travel-planning-agent/plan-1")).toBe(true);
  });

  it("別 Agent・接頭辞違い・planId 欠落は対象外", () => {
    expect(planningAgentPlanIdFromPath("/agents/travel-chat-agent/plan-1")).toBeNull();
    expect(planningAgentPlanIdFromPath("/agents/travel-planning-agent")).toBeNull();
    expect(planningAgentPlanIdFromPath("/plans/plan-1")).toBeNull();
    expect(isPlanningAgentPath("/agents/travel-chat-agent/plan-1")).toBe(false);
    expect(isPlanningAgentPath("/plans/plan-1")).toBe(false);
  });

  it("planId の形が不正なら null を返しつつ、経路自体は Planning Agent 宛と判定する", () => {
    expect(planningAgentPlanIdFromPath("/agents/travel-planning-agent/%E0%A4%A")).toBeNull();
    expect(planningAgentPlanIdFromPath("/agents/travel-planning-agent/plan.1")).toBeNull();
    expect(
      planningAgentPlanIdFromPath(`/agents/travel-planning-agent/${"a".repeat(129)}`),
    ).toBeNull();
    expect(isPlanningAgentPath("/agents/travel-planning-agent/%E0%A4%A")).toBe(true);
    expect(isPlanningAgentPath("/agents/travel-planning-agent/")).toBe(true);
  });
});

describe("isWebSocketUpgrade", () => {
  it("Upgrade: websocket ヘッダを大文字小文字を問わず判定する", () => {
    const wsReq = new Request("https://api.example.com/agents/travel-planning-agent/plan-1", {
      headers: { Upgrade: "WebSocket" },
    });
    const httpReq = new Request("https://api.example.com/agents/travel-planning-agent/plan-1");
    expect(isWebSocketUpgrade(wsReq)).toBe(true);
    expect(isWebSocketUpgrade(httpReq)).toBe(false);
  });
});

describe("verifyPlanningAccessCookie", () => {
  it("署名付き cid Cookie が正当なら clientId を返す", async () => {
    const cid = (await serializeSigned("cid", "client-1", COOKIE_SECRET)).split(";")[0] ?? "";
    const req = new Request("https://api.example.com/agents/travel-planning-agent/plan-1", {
      headers: { cookie: cid },
    });
    expect(await verifyPlanningAccessCookie(req, COOKIE_SECRET)).toBe("client-1");
  });

  it("Cookie 未指定・署名改竄・別鍵の署名は null を返す", async () => {
    const missing = new Request("https://api.example.com/agents/travel-planning-agent/plan-1");
    expect(await verifyPlanningAccessCookie(missing, COOKIE_SECRET)).toBeNull();

    const tampered = new Request("https://api.example.com/agents/travel-planning-agent/plan-1", {
      headers: { cookie: "cid=client-1.invalidsignature" },
    });
    expect(await verifyPlanningAccessCookie(tampered, COOKIE_SECRET)).toBeNull();

    const wrongKey = (await serializeSigned("cid", "client-1", "other-secret")).split(";")[0] ?? "";
    const wrongKeyReq = new Request("https://api.example.com/agents/travel-planning-agent/plan-1", {
      headers: { cookie: wrongKey },
    });
    expect(await verifyPlanningAccessCookie(wrongKeyReq, COOKIE_SECRET)).toBeNull();
  });

  it("COOKIE_SECRET 未設定なら例外を投げる", async () => {
    const req = new Request("https://api.example.com/agents/travel-planning-agent/plan-1");
    await expect(verifyPlanningAccessCookie(req, "")).rejects.toThrow("COOKIE_SECRET");
  });
});
