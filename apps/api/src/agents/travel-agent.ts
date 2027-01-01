import { AIChatAgent } from "@cloudflare/ai-chat";
import { type Connection, type ConnectionContext, callable, getCurrentAgent } from "agents";
import type { PiHarness, PiSession } from "agents/harness/pi";
import type { Bindings } from "../env";
import {
  AGENT_CLIENT_ID_HEADER,
  CHAT_ACCESS_EXPIRES_HEADER,
  isChatAccessExpired,
} from "../lib/chat-access-token";
import { createBudgetGuardExtension } from "./pi/budget-guard";
import { createTravelPiHarness, ensureRoleSession } from "./pi/harness";
import type { PiSessionRole } from "./pi/models";
import { createOutputContractExtension } from "./pi/output-contract";
import { createDomainToolsExtension } from "./pi/tools";
import {
  AGENT_ACCESS_CLOSE_CODE,
  isAuthorizedConnectionState,
  type TravelAgentConnectionState,
  type TravelAgentState,
  TravelAgentStateSchema,
} from "./pi/travel-agent-state";
import { createUsageTrackingExtension } from "./pi/usage-tracking";

export {
  AGENT_ACCESS_CLOSE_CODE,
  isAuthorizedConnectionState,
  type TravelAgentConnectionState,
  type TravelAgentState,
  TravelAgentStateSchema,
};

/**
 * 計画生成と常駐チャットを 1 つの Durable Object でホストする統合 Agent（migration `v3`, #108）。
 *
 * `AIChatAgent` を継承しつつ `this.lifecycle.use(this.harness)`（内部 `prefix: "pi_"`）で
 * `PiHarness` を共存させ、SQLite テーブルと Alarm ライフサイクルの衝突を防ぐ。
 * 計画生成セッション（`planning`）とチャットセッション（`chat`）は `PiSessions` で
 * 別会話として分離管理し、共有 Evidence Store（#119）のみ DO 内で共有する。
 */
export class TravelAgent extends AIChatAgent<Bindings, TravelAgentState> {
  initialState: TravelAgentState = TravelAgentStateSchema.parse({});

  /** 現在実行中（または直近の）セッション役割。AI Gateway メタデータに反映する。 */
  private activeRole: PiSessionRole = "planning";

  /** 日内ツール重複排除のスコープキー（例: `"day-1"`, `"chat"`）。 */
  private activeDayKey = "day-1";

  /** `PiHarness` ランタイム（SQLite プレフィックス `pi_` で `AIChatAgent` と共存）。 */
  readonly harness: PiHarness;

  constructor(ctx: DurableObjectState, env: Bindings) {
    super(ctx, env);
    this.harness = createTravelPiHarness({
      getEnv: () => this.env,
      getPlanId: () => this.name,
      getSessionRole: () => this.activeRole,
      extensions: [
        createUsageTrackingExtension({
          getEnv: () => this.env,
          getPlanId: () => this.name,
          getSessionRole: () => this.activeRole,
          waitUntil: (promise) => this.ctx.waitUntil(promise),
        }),
        createBudgetGuardExtension({
          getEnv: () => this.env,
          getSessionRole: () => this.activeRole,
        }),
        createDomainToolsExtension({
          getEnv: () => this.env,
          getDayKey: () => this.activeDayKey,
        }),
        createOutputContractExtension({
          getSessionRole: () => this.activeRole,
        }),
      ],
    });
    this.lifecycle.use(this.harness);
  }

  /** クライアント起点の state 書き換えを拒否し、サーバ側の変更のみ許可する。 */
  validateStateChange(next: TravelAgentState, source: Connection | "server"): void {
    if (source !== "server") {
      throw new Error("client state updates are not allowed");
    }
    const result = TravelAgentStateSchema.safeParse(next);
    if (!result.success) {
      throw new Error(`Invalid TravelAgentState: ${result.error.message}`);
    }
  }

  /**
   * 統一認可ゲートが付与した検証済みヘッダを接続 state に保存し、期限到来時に 4001 で切断する。
   */
  async onConnect(
    connection: Connection<TravelAgentConnectionState>,
    ctx: ConnectionContext,
  ): Promise<void> {
    const clientId = ctx.request.headers.get(AGENT_CLIENT_ID_HEADER)?.trim() ?? "";
    const expSec = Number(ctx.request.headers.get(CHAT_ACCESS_EXPIRES_HEADER));
    const expiresAt = expSec * 1000;

    if (!clientId || isChatAccessExpired(expiresAt)) {
      connection.close(AGENT_ACCESS_CLOSE_CODE, "Agent access expired or unauthorized");
      return;
    }

    connection.setState({ clientId, accessExpiresAt: expiresAt });
    try {
      await this.schedule(
        new Date(expiresAt),
        "expireConnection",
        { connectionId: connection.id, expiresAt },
        { idempotent: true },
      );
    } catch (error) {
      connection.close(AGENT_ACCESS_CLOSE_CODE, "Agent access scheduling failed");
      throw error;
    }
  }

  /** 期限到来時に当該接続を 4001 で閉じる（schedule コールバック）。 */
  async expireConnection(payload: { connectionId: string; expiresAt: number }): Promise<void> {
    if (!isChatAccessExpired(payload.expiresAt)) return;
    for (const connection of this.getConnections<TravelAgentConnectionState>()) {
      if (connection.id !== payload.connectionId) continue;
      if (!isAuthorizedConnectionState(connection.state)) {
        connection.close(AGENT_ACCESS_CLOSE_CODE, "Agent access expired");
      }
    }
  }

  /**
   * 呼び出し元接続が認可済みかつ有効期限内であることを強制する。
   * 未認可・期限切れの場合は 4001 で切断し例外を送出する。
   */
  private assertAuthorizedConnection(): TravelAgentConnectionState {
    const { connection } = getCurrentAgent<TravelAgent>();
    const state = connection?.state as TravelAgentConnectionState | null | undefined;
    if (!isAuthorizedConnectionState(state)) {
      connection?.close(AGENT_ACCESS_CLOSE_CODE, "Unauthorized or expired connection");
      throw new Error("unauthorized");
    }
    return state;
  }

  /** 指定ロール（`planning` / `chat`）の `PiSession` を取得または作成する。 */
  async getOrCreateSession(role: PiSessionRole): Promise<PiSession> {
    this.activeRole = role;
    const existingId =
      role === "planning" ? this.state.planningSessionId : this.state.chatSessionId;
    const { session, created } = await ensureRoleSession(this.harness, role, existingId);
    if (created) {
      if (role === "planning") {
        this.setState({ ...this.state, planningSessionId: session.id });
      } else {
        this.setState({ ...this.state, chatSessionId: session.id });
      }
    }
    return session;
  }

  /**
   * 計画生成を開始する `@callable` エントリ。
   * 未認可または期限切れ接続からの呼び出しは拒否する（#108）。
   * 生成オーケストレーション本体は H2-1 (#117) で接続する。
   */
  @callable()
  async start(): Promise<{ sessionId: string }> {
    this.assertAuthorizedConnection();
    const session = await this.getOrCreateSession("planning");
    if (this.state.phase === "idle" || this.state.phase === "error") {
      this.setState({ ...this.state, phase: "planning", error: null });
    }
    return { sessionId: session.id };
  }

  /**
   * 常駐チャット受信ハンドラ（H2-2 #114 で `PiHarness watch() -> UIMessageStream` を実装）。
   */
  async onChatMessage(): Promise<Response> {
    this.assertAuthorizedConnection();
    await this.getOrCreateSession("chat");
    return new Response("TravelAgent chat pipeline is provisioned in Phase H2", { status: 501 });
  }
}
