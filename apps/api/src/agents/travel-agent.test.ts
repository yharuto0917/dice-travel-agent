import { describe, expect, it } from "vitest";
import {
  DEFAULT_CHAT_MAX_TURNS,
  DEFAULT_PLANNING_MAX_TURNS,
  sessionConfigForRole,
} from "./pi/harness";
import { PI_CHAT_MODEL, PI_PLANNER_MODEL } from "./pi/models";
import {
  AGENT_ACCESS_CLOSE_CODE,
  isAuthorizedConnectionState,
  TravelAgentStateSchema,
} from "./pi/travel-agent-state";

describe("TravelAgent（統合 DO 基盤）", () => {
  it("初期 state スキーマが安全にパースされ、計画生成とチャットセッションを分離保持する", () => {
    const state = TravelAgentStateSchema.parse({});
    expect(state).toEqual({
      phase: "idle",
      planningSessionId: null,
      chatSessionId: null,
      error: null,
    });
  });

  it("認可接続状態の検証が未認可・期限切れを拒否し、4001 close code が定義されている", () => {
    const now = 1_800_000_000_000;
    expect(AGENT_ACCESS_CLOSE_CODE).toBe(4001);
    expect(isAuthorizedConnectionState(null, now)).toBe(false);
    expect(isAuthorizedConnectionState(undefined, now)).toBe(false);
    expect(isAuthorizedConnectionState({ clientId: "", accessExpiresAt: now + 60_000 }, now)).toBe(
      false,
    );
    expect(isAuthorizedConnectionState({ clientId: "c1", accessExpiresAt: now }, now)).toBe(false);
    expect(isAuthorizedConnectionState({ clientId: "c1", accessExpiresAt: now - 1 }, now)).toBe(
      false,
    );
    expect(isAuthorizedConnectionState({ clientId: "c1", accessExpiresAt: now + 1 }, now)).toBe(
      true,
    );
  });

  it("ロール別にモデル・思考レベル・maxTurns を切り替える", () => {
    expect(sessionConfigForRole("planning")).toEqual({
      model: { provider: PI_PLANNER_MODEL.provider, modelId: PI_PLANNER_MODEL.id },
      thinkingLevel: PI_PLANNER_MODEL.thinkingLevel,
      maxTurns: DEFAULT_PLANNING_MAX_TURNS,
    });
    expect(sessionConfigForRole("chat")).toEqual({
      model: { provider: PI_CHAT_MODEL.provider, modelId: PI_CHAT_MODEL.id },
      thinkingLevel: PI_CHAT_MODEL.thinkingLevel,
      maxTurns: DEFAULT_CHAT_MAX_TURNS,
    });
  });
});
