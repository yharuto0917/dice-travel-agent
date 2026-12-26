import { describe, expect, it } from "vitest";
import type { Bindings } from "../env";
import { agentCorsHeaders, isAllowedOrigin, resolveAllowedOrigins } from "./cors";

const WEB_ORIGIN = "https://dice-travel-agent.yharuto.dev";
const STG_WEB_ORIGIN = "https://dice-travel-agent-stg.yharuto.dev";

/** テストに必要なフィールドだけを持つ最小の env。 */
function env(overrides: Partial<Bindings> = {}): Bindings {
  return { WEB_ORIGIN, ...overrides } as Bindings;
}

function request(origin?: string): Request {
  return new Request("https://api.example.com/agents/travel-chat-agent/plan-1/get-messages", {
    headers: origin ? { origin } : {},
  });
}

describe("CORS 許可オリジンの判定", () => {
  it("本番フロント（WEB_ORIGIN）を許可する", () => {
    expect(isAllowedOrigin(WEB_ORIGIN, env())).toBe(true);
  });

  it("ローカル開発のオリジンを許可する", () => {
    expect(isAllowedOrigin("http://localhost:3000", env())).toBe(true);
    expect(isAllowedOrigin("http://127.0.0.1:3000", env())).toBe(true);
  });

  it("許可リスト外のオリジンを拒否する", () => {
    expect(isAllowedOrigin("https://evil.example.com", env())).toBe(false);
    // 前方一致で通してしまわないこと（サブドメイン偽装の防止）。
    expect(isAllowedOrigin(`${WEB_ORIGIN}.evil.example.com`, env())).toBe(false);
  });

  it("WEB_ORIGIN 未設定でも本番オリジンを勝手に許可しない", () => {
    expect(isAllowedOrigin(WEB_ORIGIN, env({ WEB_ORIGIN: undefined }))).toBe(false);
  });

  it("stg 環境の WEB_ORIGIN のみ許可し、本番と stg を混同しない", () => {
    const stgEnv = env({ WEB_ORIGIN: STG_WEB_ORIGIN });
    expect(isAllowedOrigin(STG_WEB_ORIGIN, stgEnv)).toBe(true);
    expect(isAllowedOrigin(WEB_ORIGIN, stgEnv)).toBe(false);
    expect(isAllowedOrigin(STG_WEB_ORIGIN, env())).toBe(false);
  });

  it("CORS_ALLOWED_ORIGINS のカンマ区切り追加オリジンを空白・末尾スラッシュ正規化して許可する", () => {
    const configured = env({
      CORS_ALLOWED_ORIGINS: ` ${STG_WEB_ORIGIN}/ , https://preview.yharuto.dev/ , , `,
    });
    expect(isAllowedOrigin(WEB_ORIGIN, configured)).toBe(true);
    expect(isAllowedOrigin(STG_WEB_ORIGIN, configured)).toBe(true);
    expect(isAllowedOrigin("https://preview.yharuto.dev", configured)).toBe(true);
    // リクエスト側の Origin は正規化せず厳密比較する（末尾スラッシュ付きは拒否）。
    expect(isAllowedOrigin(`${STG_WEB_ORIGIN}/`, configured)).toBe(false);
  });

  it("WEB_ORIGIN の末尾スラッシュ・前後空白も設定値側では正規化して扱う", () => {
    const configured = env({ WEB_ORIGIN: `  ${STG_WEB_ORIGIN}/  ` });
    expect(isAllowedOrigin(STG_WEB_ORIGIN, configured)).toBe(true);
  });

  it("CORS_ALLOWED_ORIGINS にワイルドカードやパス付きURL・不正スキームが含まれても無視する", () => {
    const configured = env({
      CORS_ALLOWED_ORIGINS:
        "*, null, https://evil.example.com/path, https://user:pass@evil.example.com, javascript:alert(1)",
    });
    const allowed = resolveAllowedOrigins(configured);
    expect(allowed.has("*")).toBe(false);
    expect(allowed.has("null")).toBe(false);
    expect(allowed.has("https://evil.example.com")).toBe(false);
    expect(isAllowedOrigin("*", configured)).toBe(false);
    expect(isAllowedOrigin("https://evil.example.com", configured)).toBe(false);
  });
});

describe("Agent 経路の CORS ヘッダ", () => {
  it("許可オリジンにはワイルドカードではなくオリジンそのものを返す", () => {
    const headers = agentCorsHeaders(request(WEB_ORIGIN), env());
    // `credentials: "include"` の fetch では "*" がブラウザに拒否される。
    expect(headers?.["Access-Control-Allow-Origin"]).toBe(WEB_ORIGIN);
    expect(headers?.["Access-Control-Allow-Credentials"]).toBe("true");
  });

  it("CORS_ALLOWED_ORIGINS で許可された stg オリジンにも資格情報付きヘッダを返す", () => {
    const headers = agentCorsHeaders(
      request(STG_WEB_ORIGIN),
      env({ CORS_ALLOWED_ORIGINS: STG_WEB_ORIGIN }),
    );
    expect(headers?.["Access-Control-Allow-Origin"]).toBe(STG_WEB_ORIGIN);
    expect(headers?.["Access-Control-Allow-Credentials"]).toBe("true");
    expect(headers?.Vary).toBe("Origin");
  });

  it("オリジンごとに応答が変わることを Vary で示す", () => {
    expect(agentCorsHeaders(request(WEB_ORIGIN), env())?.Vary).toBe("Origin");
  });

  it("許可ヘッダを実値で列挙する（資格情報付きでは '*' が効かない）", () => {
    const headers = agentCorsHeaders(request(WEB_ORIGIN), env());
    expect(headers?.["Access-Control-Allow-Headers"]).not.toBe("*");
    expect(headers?.["Access-Control-Allow-Headers"]).toContain("Content-Type");
  });

  it("許可外オリジンにはヘッダを付けない", () => {
    expect(agentCorsHeaders(request("https://evil.example.com"), env())).toBeUndefined();
  });

  it("Origin ヘッダの無い呼び出し（非ブラウザ）にはヘッダを付けない", () => {
    expect(agentCorsHeaders(request(), env())).toBeUndefined();
  });
});
