import { describe, expect, it } from "vitest";
import { isLocalHost, resolveTurnstileSiteKey, TEST_SITE_KEY } from "./turnstile";

const STG_HOST = "dice-travel-agent-stg.yharuto.dev";
const PROD_HOST = "dice-travel-agent.yharuto.dev";
const STG_SITE_KEY = "0x4AAAAAAHCL1GYrZVLaBDbN";
const PROD_SITE_KEY = "0x4AAAAAADsV8gx_ijjCCcIF";

describe("isLocalHost", () => {
  it("localhost・ループバック・*.localhost をローカル環境として判定する", () => {
    expect(isLocalHost("localhost")).toBe(true);
    expect(isLocalHost("LOCALHOST")).toBe(true);
    expect(isLocalHost("127.0.0.1")).toBe(true);
    expect(isLocalHost("[::1]")).toBe(true);
    expect(isLocalHost("::1")).toBe(true);
    expect(isLocalHost("app.localhost")).toBe(true);
  });

  it("stg・本番および類似ドメインはローカル環境とみなさない", () => {
    expect(isLocalHost(STG_HOST)).toBe(false);
    expect(isLocalHost(PROD_HOST)).toBe(false);
    expect(isLocalHost("localhost.yharuto.dev")).toBe(false);
    expect(isLocalHost("notlocalhost")).toBe(false);
    expect(isLocalHost(undefined)).toBe(false);
    expect(isLocalHost("")).toBe(false);
  });
});

describe("resolveTurnstileSiteKey", () => {
  it("stg ホスト名では isLocalHost にならず NEXT_PUBLIC_TURNSTILE_SITE_KEY を使用する", () => {
    expect(resolveTurnstileSiteKey(STG_HOST, STG_SITE_KEY)).toBe(STG_SITE_KEY);
    expect(resolveTurnstileSiteKey(STG_HOST, `  ${STG_SITE_KEY}  `)).toBe(STG_SITE_KEY);
  });

  it("本番ホスト名では本番サイトキーを使用する", () => {
    expect(resolveTurnstileSiteKey(PROD_HOST, PROD_SITE_KEY)).toBe(PROD_SITE_KEY);
  });

  it("非ローカル環境でもサイトキーが未設定・空文字・空白のみならテストキーへ安全にフォールバックする", () => {
    expect(resolveTurnstileSiteKey(STG_HOST, undefined)).toBe(TEST_SITE_KEY);
    expect(resolveTurnstileSiteKey(STG_HOST, "")).toBe(TEST_SITE_KEY);
    expect(resolveTurnstileSiteKey(STG_HOST, "   ")).toBe(TEST_SITE_KEY);
  });

  it("ローカル環境ではサイトキーが設定されていても常にテストキーを使用する", () => {
    expect(resolveTurnstileSiteKey("localhost", STG_SITE_KEY)).toBe(TEST_SITE_KEY);
    expect(resolveTurnstileSiteKey("127.0.0.1", PROD_SITE_KEY)).toBe(TEST_SITE_KEY);
    expect(resolveTurnstileSiteKey("preview.localhost", STG_SITE_KEY)).toBe(TEST_SITE_KEY);
    expect(resolveTurnstileSiteKey("[::1]", STG_SITE_KEY)).toBe(TEST_SITE_KEY);
  });
});
