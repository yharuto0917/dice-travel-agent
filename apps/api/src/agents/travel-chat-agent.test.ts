import type { Connection, ConnectionContext } from "agents";
import type { UIMessage } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Bindings } from "../env";
import { CHAT_ACCESS_EXPIRES_HEADER } from "../lib/chat-access-token";
import {
  CLIENT_IP_HASH_HEADER,
  hashClientIp,
  IP_RATE_LIMITS,
  ipBucketKey,
  jstDayKey,
  RATE_LIMITS,
} from "../lib/rate-limit";

interface SqliteStatement {
  all(...params: unknown[]): Record<string, unknown>[];
  run(...params: unknown[]): unknown;
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
}

const mockGetCurrentAgent = vi.fn();
const mockClassifyIntent = vi.fn();

vi.mock("agents", () => ({
  callable: () => () => undefined,
  getCurrentAgent: () => mockGetCurrentAgent(),
}));

vi.mock("@cloudflare/ai-chat", () => ({
  AIChatAgent: class {
    env: Bindings;
    name = "plan-1";
    messages: UIMessage[] = [];
    state = {};
    setState = vi.fn();
    schedule = vi.fn().mockResolvedValue(undefined);
    getConnection = vi.fn();
    constructor(_ctx: DurableObjectState, env: Bindings) {
      this.env = env;
    }
  },
}));

vi.mock("./chat/intent", () => ({
  classifyIntent: (...args: unknown[]) => mockClassifyIntent(...args),
}));

import { TravelChatAgent } from "./travel-chat-agent";

async function createTestD1() {
  const sqliteModuleName = "node:sqlite";
  const { DatabaseSync } = (await import(sqliteModuleName)) as {
    DatabaseSync: new (path: string) => SqliteDatabase;
  };
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE plans (
      id text PRIMARY KEY NOT NULL,
      client_id text NOT NULL,
      status text DEFAULT 'draft' NOT NULL,
      title text,
      destination_pref_code text,
      destination_pref text,
      conditions text,
      plan text,
      version integer DEFAULT 1 NOT NULL,
      created_at text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
      updated_at text DEFAULT (CURRENT_TIMESTAMP) NOT NULL
    );
    CREATE TABLE rate_limits (
      client_id text NOT NULL,
      scope text NOT NULL,
      day text NOT NULL,
      count integer DEFAULT 0 NOT NULL,
      updated_at text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
      PRIMARY KEY(client_id, scope, day)
    );
    CREATE TABLE chat_messages (
      id text PRIMARY KEY NOT NULL,
      plan_id text NOT NULL,
      role text NOT NULL,
      content text NOT NULL,
      created_at text DEFAULT (CURRENT_TIMESTAMP) NOT NULL
    );
  `);

  const makeStatement = (query: string, params: unknown[] = []) => {
    const execAll = () => {
      const rows = sqlite.prepare(query).all(...params);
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
        const rows = sqlite.prepare(query).all(...params);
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

  return { d1, sqlite };
}

function createCompletedPlanRow(sqlite: SqliteDatabase, planId: string, clientId: string) {
  sqlite
    .prepare(
      `INSERT INTO plans (id, client_id, status, title, plan) VALUES (?, ?, 'completed', 'テスト旅', ?)`,
    )
    .run(planId, clientId, JSON.stringify({ title: "テスト旅", days: [] }));
}

describe("TravelChatAgent dual-key rate limit", () => {
  beforeEach(() => {
    mockGetCurrentAgent.mockReset();
    mockClassifyIntent.mockReset();
  });

  it("onConnect は認可ゲートからのクライアント IP ハッシュを接続 state へ保存し、欠如時は切断する", async () => {
    const agent = new TravelChatAgent({} as DurableObjectState, {} as Bindings);
    const futureExpSec = Math.floor(Date.now() / 1000) + 3600;
    const clientIpHash = await hashClientIp("secret", "203.0.113.42");

    const validConn = {
      id: "conn-1",
      close: vi.fn(),
      setState: vi.fn(),
    } as unknown as Connection<{ accessExpiresAt: number; clientIpHash: string }>;

    await agent.onConnect(validConn, {
      request: new Request("https://example.com/agents/travel-chat-agent/plan-1", {
        headers: {
          [CHAT_ACCESS_EXPIRES_HEADER]: String(futureExpSec),
          [CLIENT_IP_HASH_HEADER]: clientIpHash,
        },
      }),
    } as ConnectionContext);

    expect(validConn.close).not.toHaveBeenCalled();
    expect(validConn.setState).toHaveBeenCalledWith({
      accessExpiresAt: futureExpSec * 1000,
      clientIpHash,
    });

    const missingIpConn = {
      id: "conn-2",
      close: vi.fn(),
      setState: vi.fn(),
    } as unknown as Connection<{ accessExpiresAt: number; clientIpHash: string }>;

    await agent.onConnect(missingIpConn, {
      request: new Request("https://example.com/agents/travel-chat-agent/plan-1", {
        headers: {
          [CHAT_ACCESS_EXPIRES_HEADER]: String(futureExpSec),
        },
      }),
    } as ConnectionContext);

    expect(missingIpConn.close).toHaveBeenCalledWith(4001, "Chat access expired");
    expect(missingIpConn.setState).not.toHaveBeenCalled();
  });

  it("onChatMessage はハッシュ化 IP のチャット上限に達したら LLM を呼ばずレート制限メッセージを返す", async () => {
    const { d1, sqlite } = await createTestD1();
    const clientIpHash = await hashClientIp("secret", "203.0.113.55");
    createCompletedPlanRow(sqlite, "plan-1", "fresh-client");

    // すでに同一 IP で 60 回消費済みにしておく（cid は 0 回）
    sqlite
      .prepare("INSERT INTO rate_limits (client_id, scope, day, count) VALUES (?, 'chat', ?, ?)")
      .run(ipBucketKey(clientIpHash), jstDayKey(new Date()), IP_RATE_LIMITS.chat);

    const agent = new TravelChatAgent(
      {} as DurableObjectState,
      { DB: d1, COOKIE_SECRET: "secret" } as Bindings,
    );
    (agent as unknown as { name: string }).name = "plan-1";
    (agent as unknown as { messages: UIMessage[] }).messages = [
      {
        id: "msg-1",
        role: "user",
        parts: [{ type: "text", text: "2日目のランチを変更したい" }],
      },
    ];

    mockGetCurrentAgent.mockReturnValue({
      connection: {
        state: { accessExpiresAt: Date.now() + 60_000, clientIpHash },
        close: vi.fn(),
      },
    });

    const res = await agent.onChatMessage(vi.fn());
    expect(res).toBeDefined();
    if (!res) return;
    const body = await res.text();

    expect(body).toContain(`本日のチャット回数の上限（${IP_RATE_LIMITS.chat}回）に達しました。`);
    expect(body).toContain('"type":"data-rate-limit"');
    expect(mockClassifyIntent).not.toHaveBeenCalled();
  });

  it("onChatMessage は cid のチャット上限に達したときもレート制限メッセージを返す", async () => {
    const { d1, sqlite } = await createTestD1();
    const clientIpHash = await hashClientIp("secret", "203.0.113.88");
    createCompletedPlanRow(sqlite, "plan-1", "heavy-client");

    sqlite
      .prepare("INSERT INTO rate_limits (client_id, scope, day, count) VALUES (?, 'chat', ?, ?)")
      .run("cid:heavy-client", jstDayKey(new Date()), RATE_LIMITS.chat);

    const agent = new TravelChatAgent(
      {} as DurableObjectState,
      { DB: d1, COOKIE_SECRET: "secret" } as Bindings,
    );
    (agent as unknown as { name: string }).name = "plan-1";
    (agent as unknown as { messages: UIMessage[] }).messages = [
      {
        id: "msg-2",
        role: "user",
        parts: [{ type: "text", text: "おすすめのカフェを教えて" }],
      },
    ];

    mockGetCurrentAgent.mockReturnValue({
      connection: {
        state: { accessExpiresAt: Date.now() + 60_000, clientIpHash },
        close: vi.fn(),
      },
    });

    const res = await agent.onChatMessage(vi.fn());
    expect(res).toBeDefined();
    if (!res) return;
    const body = await res.text();

    expect(body).toContain(`本日のチャット回数の上限（${RATE_LIMITS.chat}回）に達しました。`);
    expect(mockClassifyIntent).not.toHaveBeenCalled();
  });
});
