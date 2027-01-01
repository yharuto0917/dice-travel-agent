import { z } from "zod";
import { isChatAccessExpired } from "../../lib/chat-access-token";

/** 認可失効・未認可で閉じるアプリケーション定義 WebSocket close code。 */
export const AGENT_ACCESS_CLOSE_CODE = 4001;

/** Hibernation をまたいで保持する接続単位の認可状態。 */
export interface TravelAgentConnectionState {
  /** 検証済みクライアントID（署名付き cid + 所有者確認済み）。 */
  clientId: string;
  /** アクセストークンの失効時刻（UNIX ミリ秒）。 */
  accessExpiresAt: number;
}

/** 統合 DO (`TravelAgent`) の同期 state スキーマ。 */
export const TravelAgentStateSchema = z.object({
  phase: z.enum(["idle", "planning", "ready", "error"]).default("idle"),
  planningSessionId: z.string().nullable().default(null),
  chatSessionId: z.string().nullable().default(null),
  error: z.string().nullable().default(null),
});

export type TravelAgentState = z.infer<typeof TravelAgentStateSchema>;

/**
 * 接続の認可状態を検証する純粋ヘルパー。
 * 未認可・期限切れの場合は false を返す。
 */
export function isAuthorizedConnectionState(
  state: TravelAgentConnectionState | null | undefined,
  now: number = Date.now(),
): state is TravelAgentConnectionState {
  if (!state || typeof state.clientId !== "string" || state.clientId.length === 0) {
    return false;
  }
  return !isChatAccessExpired(state.accessExpiresAt, now);
}
