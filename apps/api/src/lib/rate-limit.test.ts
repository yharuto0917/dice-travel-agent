import { RateLimitStatusSchema } from "@repo/shared";
import { describe, expect, it, vi } from "vitest";
import {
  buildStatus,
  consumeRateLimit,
  isRateLimitAllowlisted,
  jstDayKey,
  nextResetAt,
  peekRateLimit,
  RATE_LIMITS,
  type RateLimitEnv,
  resolveRateLimit,
} from "./rate-limit";

type DbArg = Parameters<typeof consumeRateLimit>[0];

/**
 * `consumeRateLimit` / `peekRateLimit` の D1 呼び出しを検証する最小モック DB。
 * `setWhere` の SQL チャンクに渡された上限値を抽出し、上限未満なら加算・到達済みなら空配列を返す。
 */
function createMockDb(initialCount = 0) {
  let count = initialCount;
  let capturedLimit: number | undefined;

  const insert = vi.fn(() => ({
    values: vi.fn(() => ({
      onConflictDoUpdate: vi.fn((cfg: { setWhere?: { queryChunks?: unknown[] } }) => {
        const numericChunk = cfg.setWhere?.queryChunks?.find(
          (chunk): chunk is number => typeof chunk === "number",
        );
        capturedLimit = numericChunk;
        return {
          returning: vi.fn(async () => {
            if (capturedLimit !== undefined && count < capturedLimit) {
              count += 1;
              return [{ count }];
            }
            return [];
          }),
        };
      }),
    })),
  }));

  const select = vi.fn(() => ({
    from: vi.fn(() => ({
      where: vi.fn(async () => (count > 0 ? [{ count }] : [])),
    })),
  }));

  return {
    db: { insert, select } as unknown as DbArg,
    insert,
    select,
    getCapturedLimit: () => capturedLimit,
  };
}

describe("jstDayKey", () => {
  it("UTC を JST(+9) の暦日へ変換する", () => {
    // 2026-06-28T10:00:00Z = 2026-06-28T19:00 JST → 同日
    expect(jstDayKey(new Date("2026-06-28T10:00:00Z"))).toBe("2026-06-28");
  });

  it("JST で日付が繰り上がる UTC 夜間を翌日として扱う", () => {
    // 2026-06-28T15:30:00Z = 2026-06-29T00:30 JST → 翌日
    expect(jstDayKey(new Date("2026-06-28T15:30:00Z"))).toBe("2026-06-29");
  });

  it("JST 0:00 ちょうど（UTC 前日 15:00）を新しい日として扱う", () => {
    expect(jstDayKey(new Date("2026-06-28T15:00:00Z"))).toBe("2026-06-29");
  });
});

describe("nextResetAt", () => {
  it("次の JST 0:00 を UTC(前日15:00Z) で返す", () => {
    // 2026-06-28 昼(JST) の次のリセットは 2026-06-29T00:00 JST = 2026-06-28T15:00Z
    expect(nextResetAt(new Date("2026-06-28T03:00:00Z"))).toBe("2026-06-28T15:00:00.000Z");
  });

  it("月をまたぐ日次リセットを正しく計算する", () => {
    // 2026-06-30 夜(JST) の次のリセットは 2026-07-01T00:00 JST = 2026-06-30T15:00Z
    expect(nextResetAt(new Date("2026-06-30T12:00:00Z"))).toBe("2026-06-30T15:00:00.000Z");
  });
});

describe("resolveRateLimit", () => {
  it("本番相当（環境変数未設定）では必ず既定上限 plan=2 / chat=20 を返す", () => {
    expect(resolveRateLimit("plan")).toBe(2);
    expect(resolveRateLimit("chat")).toBe(20);
    expect(resolveRateLimit("plan", {})).toBe(2);
    expect(resolveRateLimit("chat", {})).toBe(20);
  });

  it("stg 相当の正の整数文字列でスコープ別上限を上書きできる", () => {
    const stgEnv: RateLimitEnv = {
      RATE_LIMIT_PLAN_DAILY: "50",
      RATE_LIMIT_CHAT_DAILY: "200",
    };
    expect(resolveRateLimit("plan", stgEnv)).toBe(50);
    expect(resolveRateLimit("chat", stgEnv)).toBe(200);
    // 前後空白があっても正の整数なら受理する。
    expect(resolveRateLimit("plan", { RATE_LIMIT_PLAN_DAILY: " 50 " })).toBe(50);
  });

  it("空文字・0以下・小数・非数値・安全整数超過などの不正値は既定値へフォールバックする", () => {
    const invalidValues = [
      "",
      "   ",
      "0",
      "-1",
      "-20",
      "1.5",
      "50px",
      "abc",
      "NaN",
      "Infinity",
      "999999999999999999999999",
    ];
    for (const raw of invalidValues) {
      expect(resolveRateLimit("plan", { RATE_LIMIT_PLAN_DAILY: raw })).toBe(2);
      expect(resolveRateLimit("chat", { RATE_LIMIT_CHAT_DAILY: raw })).toBe(20);
    }
  });
});

describe("isRateLimitAllowlisted", () => {
  it("未設定・空文字のときは誰に対しても false を返す", () => {
    expect(isRateLimitAllowlisted("client-1")).toBe(false);
    expect(isRateLimitAllowlisted("client-1", {})).toBe(false);
    expect(isRateLimitAllowlisted("client-1", { RATE_LIMIT_ALLOWLIST_CLIENT_IDS: " , " })).toBe(
      false,
    );
  });

  it("カンマ区切りリストの完全一致のみ許可し、空白と空要素を無視する", () => {
    const env: RateLimitEnv = {
      RATE_LIMIT_ALLOWLIST_CLIENT_IDS: " client-a , client-b , ",
    };
    expect(isRateLimitAllowlisted("client-a", env)).toBe(true);
    expect(isRateLimitAllowlisted("client-b", env)).toBe(true);
    expect(isRateLimitAllowlisted("client-c", env)).toBe(false);
    expect(isRateLimitAllowlisted("client", env)).toBe(false);
    expect(isRateLimitAllowlisted("", env)).toBe(false);
  });
});

describe("buildStatus", () => {
  const now = new Date("2026-06-28T03:00:00Z");

  it("残回数を上限から算出する", () => {
    const s = buildStatus("plan", 1, now);
    expect(s).toMatchObject({ scope: "plan", limit: 2, used: 1, remaining: 1 });
    expect(s.resetAt).toBe("2026-06-28T15:00:00.000Z");
  });

  it("上限超過でも残回数は 0 でクランプする", () => {
    expect(buildStatus("plan", 5, now).remaining).toBe(0);
  });

  it("スコープ別の上限（plan=2 / chat=20）を反映する", () => {
    expect(RATE_LIMITS).toEqual({ plan: 2, chat: 20 });
    expect(buildStatus("chat", 0, now).remaining).toBe(20);
  });

  it("env 指定時は上書き上限から残回数を算出する", () => {
    const stgEnv: RateLimitEnv = {
      RATE_LIMIT_PLAN_DAILY: "50",
      RATE_LIMIT_CHAT_DAILY: "200",
    };
    expect(buildStatus("plan", 10, now, stgEnv)).toMatchObject({
      scope: "plan",
      limit: 50,
      used: 10,
      remaining: 40,
    });
    expect(buildStatus("chat", 199, now, stgEnv)).toMatchObject({
      scope: "chat",
      limit: 200,
      used: 199,
      remaining: 1,
    });
  });
});

describe("consumeRateLimit / peekRateLimit", () => {
  const now = new Date("2026-06-28T03:00:00Z");

  it("本番相当（env 未上書き）では 2回/日 で上限到達し 3回目で allowed=false になる", async () => {
    const mock = createMockDb(0);
    const first = await consumeRateLimit(mock.db, "client-1", "plan", now, {});
    const second = await consumeRateLimit(mock.db, "client-1", "plan", now, {});
    const third = await consumeRateLimit(mock.db, "client-1", "plan", now, {});

    expect(mock.getCapturedLimit()).toBe(2);
    expect(first).toMatchObject({ allowed: true, limit: 2, used: 1, remaining: 1 });
    expect(second).toMatchObject({ allowed: true, limit: 2, used: 2, remaining: 0 });
    expect(third).toMatchObject({ allowed: false, limit: 2, used: 2, remaining: 0 });
  });

  it("stg 相当（RATE_LIMIT_PLAN_DAILY=50）では 3回目以降も許可され 50回まで到達できる", async () => {
    const stgEnv: RateLimitEnv = { RATE_LIMIT_PLAN_DAILY: "50" };
    const mock = createMockDb(2);

    const third = await consumeRateLimit(mock.db, "client-1", "plan", now, stgEnv);
    expect(mock.getCapturedLimit()).toBe(50);
    expect(third).toMatchObject({ allowed: true, limit: 50, used: 3, remaining: 47 });

    const peek = await peekRateLimit(mock.db, "client-1", "plan", now, stgEnv);
    expect(peek).toMatchObject({ scope: "plan", limit: 50, used: 3, remaining: 47 });
  });

  it("allowlist 対象クライアントは DB を消費せず allowed=true でスキーマ準拠のレスポンスを返す", async () => {
    const env: RateLimitEnv = {
      RATE_LIMIT_PLAN_DAILY: "50",
      RATE_LIMIT_ALLOWLIST_CLIENT_IDS: "eval-runner, qa-client",
    };
    const mock = createMockDb(50);

    const consumed = await consumeRateLimit(mock.db, "eval-runner", "plan", now, env);
    expect(consumed).toMatchObject({
      allowed: true,
      scope: "plan",
      limit: 50,
      used: 0,
      remaining: 50,
      resetAt: "2026-06-28T15:00:00.000Z",
    });
    expect(RateLimitStatusSchema.safeParse(consumed).success).toBe(true);
    expect(mock.insert).not.toHaveBeenCalled();
    expect(mock.select).not.toHaveBeenCalled();

    const peeked = await peekRateLimit(mock.db, "eval-runner", "plan", now, env);
    expect(peeked).toMatchObject({ scope: "plan", limit: 50, used: 0, remaining: 50 });
    expect(RateLimitStatusSchema.safeParse(peeked).success).toBe(true);
    expect(mock.select).not.toHaveBeenCalled();
  });
});
