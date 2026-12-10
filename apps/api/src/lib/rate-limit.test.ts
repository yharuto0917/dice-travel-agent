import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vitest";
import * as schema from "../db/schema";
import {
  buildStatus,
  cidBucketKey,
  consumeRateLimit,
  extractClientIp,
  hashClientIp,
  IP_RATE_LIMITS,
  ipBucketKey,
  jstDayKey,
  LOCAL_CLIENT_IP_FALLBACK,
  nextResetAt,
  peekRateLimit,
  pickTighterStatus,
  RATE_LIMITS,
} from "./rate-limit";

interface SqliteStatement {
  all(...params: unknown[]): Record<string, unknown>[];
  get(...params: unknown[]): Record<string, unknown> | undefined;
  run(...params: unknown[]): unknown;
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
}

/** `node:sqlite` 上に最小限の D1Database シムを張り、Drizzle + D1 batch を実 SQL で検証する。 */
async function createTestRateLimitDb() {
  const sqliteModuleName = "node:sqlite";
  const { DatabaseSync } = (await import(sqliteModuleName)) as {
    DatabaseSync: new (path: string) => SqliteDatabase;
  };
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE rate_limits (
      client_id text NOT NULL,
      scope text NOT NULL,
      day text NOT NULL,
      count integer DEFAULT 0 NOT NULL,
      updated_at text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
      PRIMARY KEY(client_id, scope, day)
    );
  `);

  const makeStatement = (query: string, params: unknown[] = []) => {
    const execAll = () => {
      const stmt = sqlite.prepare(query);
      const rows = stmt.all(...params);
      return { results: rows, success: true, meta: {} };
    };
    return {
      bind(...nextParams: unknown[]) {
        return makeStatement(query, nextParams);
      },
      async all() {
        return execAll();
      },
      async raw() {
        const stmt = sqlite.prepare(query);
        const rows = stmt.all(...params);
        return rows.map((row: Record<string, unknown>) => Object.values(row));
      },
      async run() {
        sqlite.prepare(query).run(...params);
        return { results: [], success: true, meta: {} };
      },
      async first() {
        const { results } = execAll();
        return results[0] ?? null;
      },
      _execAll: execAll,
    };
  };

  const d1 = {
    prepare(query: string) {
      return makeStatement(query);
    },
    async batch(statements: Array<ReturnType<typeof makeStatement>>) {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((stmt) => stmt._execAll());
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;

  return {
    db: drizzle(d1, { schema }),
    sqlite,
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
});

describe("extractClientIp & hashClientIp", () => {
  it("cf-connecting-ip が未設定・空文字のときは安全なローカルフォールバックを返す", () => {
    expect(extractClientIp(null)).toBe(LOCAL_CLIENT_IP_FALLBACK);
    expect(extractClientIp(undefined)).toBe(LOCAL_CLIENT_IP_FALLBACK);
    expect(extractClientIp("   ")).toBe(LOCAL_CLIENT_IP_FALLBACK);
    expect(extractClientIp(" 203.0.113.42 ")).toBe("203.0.113.42");
  });

  it("同じシークレット・IP から決定的な HMAC-SHA256 hex を生成し生 IP を含まない", async () => {
    const rawIp = "203.0.113.42";
    const h1 = await hashClientIp("secret-a", rawIp);
    const h2 = await hashClientIp("secret-a", ` ${rawIp} `);
    const hDiffIp = await hashClientIp("secret-a", "203.0.113.43");
    const hDiffSecret = await hashClientIp("secret-b", rawIp);

    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(h1).toBe(h2);
    expect(h1).not.toContain(rawIp);
    expect(h1).not.toBe(hDiffIp);
    expect(h1).not.toBe(hDiffSecret);
  });

  it("シークレット未設定時はエラーを投げる", async () => {
    await expect(hashClientIp("", "203.0.113.42")).rejects.toThrow("COOKIE_SECRET");
  });
});

describe("pickTighterStatus", () => {
  const now = new Date("2026-06-28T03:00:00Z");

  it("残回数が少ない方のバケットを返す（同数なら cid を優先）", () => {
    const cid2 = buildStatus("plan", 0, now, RATE_LIMITS.plan); // remaining 2
    const ip5 = buildStatus("plan", 1, now, IP_RATE_LIMITS.plan); // remaining 5
    const ip2 = buildStatus("plan", 4, now, IP_RATE_LIMITS.plan); // remaining 2
    const ip1 = buildStatus("plan", 5, now, IP_RATE_LIMITS.plan); // remaining 1

    expect(pickTighterStatus(cid2, ip5)).toEqual(cid2);
    expect(pickTighterStatus(cid2, ip2)).toEqual(cid2);
    expect(pickTighterStatus(cid2, ip1)).toEqual(ip1);
  });
});

describe("consumeRateLimit & peekRateLimit (dual-key)", () => {
  const now = new Date("2026-06-28T03:00:00Z");
  const secret = "test-cookie-secret";

  it("cid 上限で拒否したとき IP カウンタを膨張させない（原子的ロールバック）", async () => {
    const { db, sqlite } = await createTestRateLimitDb();
    const rawIp = "203.0.113.42";
    const clientIpHash = await hashClientIp(secret, rawIp);

    const r1 = await consumeRateLimit(db, { clientId: "user-1", clientIpHash }, "plan", now);
    const r2 = await consumeRateLimit(db, { clientId: "user-1", clientIpHash }, "plan", now);
    const r3 = await consumeRateLimit(db, { clientId: "user-1", clientIpHash }, "plan", now);

    expect(r1).toMatchObject({ allowed: true, limit: 2, used: 1, remaining: 1 });
    expect(r2).toMatchObject({ allowed: true, limit: 2, used: 2, remaining: 0 });
    expect(r3).toMatchObject({ allowed: false, limit: 2, used: 2, remaining: 0 });

    const rows = sqlite
      .prepare("SELECT client_id, count FROM rate_limits ORDER BY client_id")
      .all() as Array<{ client_id: string; count: number }>;

    expect(rows).toEqual([
      { client_id: cidBucketKey("user-1"), count: 2 },
      { client_id: ipBucketKey(clientIpHash), count: 2 },
    ]);
    // 生の IP が D1 に書き込まれていないことも確認する。
    expect(rows.some((r) => r.client_id.includes(rawIp))).toBe(false);
  });

  it("Cookie を毎回破棄しても同一 IP の日次上限（plan=6）で拒否し、拒否時に cid 行を膨張させない", async () => {
    const { db, sqlite } = await createTestRateLimitDb();
    const clientIpHash = await hashClientIp(secret, "203.0.113.99");

    // 毎回新しい clientId で 6 回までは IP 上限内として許可される
    for (let i = 1; i <= IP_RATE_LIMITS.plan; i++) {
      const res = await consumeRateLimit(db, { clientId: `anon-${i}`, clientIpHash }, "plan", now);
      expect(res.allowed).toBe(true);
    }

    // 7 回目（新規 clientId）は IP バケット超過で拒否される
    const blocked = await consumeRateLimit(db, { clientId: "anon-7", clientIpHash }, "plan", now);
    expect(blocked).toMatchObject({
      allowed: false,
      scope: "plan",
      limit: IP_RATE_LIMITS.plan,
      used: IP_RATE_LIMITS.plan,
      remaining: 0,
    });

    // 原子的ロールバック検証: 拒否された anon-7 は作成されず、IP カウンタも 6 のまま
    const anon7Row = sqlite
      .prepare("SELECT count FROM rate_limits WHERE client_id = ?")
      .get(cidBucketKey("anon-7"));
    const ipRow = sqlite
      .prepare("SELECT count FROM rate_limits WHERE client_id = ?")
      .get(ipBucketKey(clientIpHash)) as { count: number };

    expect(anon7Row).toBeUndefined();
    expect(ipRow.count).toBe(IP_RATE_LIMITS.plan);
  });

  it("peekRateLimit は cid と IP のうち厳しい方の残回数を返す", async () => {
    const { db } = await createTestRateLimitDb();
    const clientIpHash = await hashClientIp(secret, "198.51.100.10");

    // 同一 IP で別ブラウザが 5 回消費（IP 残 1 / 6）
    for (let i = 1; i <= 5; i++) {
      await consumeRateLimit(db, { clientId: `other-${i}`, clientIpHash }, "plan", now);
    }

    // 新規ブラウザ（cid 残 2 / 2）でも IP 残 1 / 6 の方が厳しいため残 1 を返す
    const statusBefore = await peekRateLimit(
      db,
      { clientId: "fresh-user", clientIpHash },
      "plan",
      now,
    );
    expect(statusBefore).toMatchObject({
      scope: "plan",
      limit: IP_RATE_LIMITS.plan,
      used: 5,
      remaining: 1,
    });

    // もう 1 回消費して IP 上限到達後は残 0 を返す
    await consumeRateLimit(db, { clientId: "fresh-user", clientIpHash }, "plan", now);
    const statusAfter = await peekRateLimit(
      db,
      { clientId: "another-user", clientIpHash },
      "plan",
      now,
    );
    expect(statusAfter).toMatchObject({
      scope: "plan",
      limit: IP_RATE_LIMITS.plan,
      used: 6,
      remaining: 0,
    });
  });

  it("chat スコープでも cid(20) と IP(60) のデュアルキー上限を適用する", async () => {
    const { db } = await createTestRateLimitDb();
    const clientIpHash = await hashClientIp(secret, "198.51.100.77");

    // 3 ブラウザ × 20 回 = 60 回で IP 上限に到達
    for (let userIdx = 1; userIdx <= 3; userIdx++) {
      for (let turn = 1; turn <= RATE_LIMITS.chat; turn++) {
        const res = await consumeRateLimit(
          db,
          { clientId: `chat-user-${userIdx}`, clientIpHash },
          "chat",
          now,
        );
        expect(res.allowed).toBe(true);
      }
      // 同一ブラウザの 21 回目は cid 上限で拒否
      const cidBlocked = await consumeRateLimit(
        db,
        { clientId: `chat-user-${userIdx}`, clientIpHash },
        "chat",
        now,
      );
      expect(cidBlocked).toMatchObject({ allowed: false, limit: RATE_LIMITS.chat, remaining: 0 });
    }

    // 4 ブラウザ目の 1 回目は IP 上限（60）で拒否
    const ipBlocked = await consumeRateLimit(
      db,
      { clientId: "chat-user-4", clientIpHash },
      "chat",
      now,
    );
    expect(ipBlocked).toMatchObject({ allowed: false, limit: IP_RATE_LIMITS.chat, remaining: 0 });
  });
});
