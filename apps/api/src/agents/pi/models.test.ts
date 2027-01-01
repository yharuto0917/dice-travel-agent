import { describe, expect, it } from "vitest";
import {
  buildAiGatewayGoogleBaseUrl,
  buildAiGatewayHeaders,
  createPiModels,
  PI_CHAT_MODEL,
  PI_HARNESS_VERSION,
  PI_LITE_MODEL,
  PI_PLANNER_MODEL,
  resolveHarnessEnv,
} from "./models";

describe("pi/models", () => {
  it("AI Gateway の環境別ベース URL とメタデータヘッダを構築する", () => {
    const env = {
      AI_GATEWAY_ACCOUNT_ID: "acc-123",
      AI_GATEWAY_NAME: "dice-travel-agent-stg",
      AI_GATEWAY_TOKEN: "secret-aig-token",
      GEMINI_API_KEY: "test-gemini-key",
    };

    expect(resolveHarnessEnv(env)).toBe("stg");
    expect(buildAiGatewayGoogleBaseUrl(env)).toBe(
      "https://gateway.ai.cloudflare.com/v1/acc-123/dice-travel-agent-stg/google-ai-studio/v1beta",
    );

    const headers = buildAiGatewayHeaders(env, {
      planId: "plan-1",
      sessionRole: "planning",
      env: "stg",
      harnessVersion: PI_HARNESS_VERSION,
    });
    expect(headers["cf-aig-authorization"]).toBe("Bearer secret-aig-token");
    expect(JSON.parse(headers["cf-aig-metadata"] ?? "{}")).toEqual({
      planId: "plan-1",
      sessionRole: "planning",
      env: "stg",
      harnessVersion: PI_HARNESS_VERSION,
    });
  });

  it("createPiModels が既定モデル（planner/chat/lite）と認証を解決できる", async () => {
    const models = createPiModels(
      {
        AI_GATEWAY_ACCOUNT_ID: "acc-123",
        AI_GATEWAY_NAME: "dice-travel-agent",
        AI_GATEWAY_TOKEN: "aig-token",
        GEMINI_API_KEY: "gemini-key-value",
      },
      { planId: "plan-9", sessionRole: "chat" },
    );

    const planner = models.getModel(PI_PLANNER_MODEL.provider, PI_PLANNER_MODEL.id);
    const chat = models.getModel(PI_CHAT_MODEL.provider, PI_CHAT_MODEL.id);
    const lite = models.getModel(PI_LITE_MODEL.provider, PI_LITE_MODEL.id);

    expect(planner).toBeDefined();
    expect(chat).toBeDefined();
    expect(lite).toBeDefined();
    expect(planner?.baseUrl).toBe(
      "https://gateway.ai.cloudflare.com/v1/acc-123/dice-travel-agent/google-ai-studio/v1beta",
    );
    expect(planner?.headers?.["cf-aig-authorization"]).toBe("Bearer aig-token");
    expect(JSON.parse(planner?.headers?.["cf-aig-metadata"] ?? "{}")).toMatchObject({
      planId: "plan-9",
      sessionRole: "chat",
      env: "prod",
    });

    const auth = await models.getAuth("google");
    expect(auth?.auth.apiKey).toBe("gemini-key-value");
  });

  it("GEMINI_API_KEY が未設定の場合は未構成扱いになる", async () => {
    const models = createPiModels(
      {
        AI_GATEWAY_ACCOUNT_ID: "acc-123",
        AI_GATEWAY_NAME: "dice-travel-agent-stg",
      },
      { planId: "plan-1", sessionRole: "planning" },
    );

    expect(await models.getAuth("google")).toBeUndefined();
  });
});
