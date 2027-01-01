import {
  createRegistry,
  type Extension,
  Harness,
  type HarnessSettings,
  type Report,
} from "@earendil-works/pi-durable";
import { PiHarness, type PiSession, type PiSessionId } from "agents/harness/pi";
import type { Bindings } from "../../env";
import {
  createPiModels,
  PI_CHAT_MODEL,
  PI_PLANNER_MODEL,
  type PiModelProfile,
  type PiSessionRole,
} from "./models";

/** 計画生成セッションの既定最大ツールターン数。 */
export const DEFAULT_PLANNING_MAX_TURNS = 16;

/** チャットセッションの既定最大ツールターン数。 */
export const DEFAULT_CHAT_MAX_TURNS = 8;

export interface CreateTravelPiHarnessOptions {
  /** DO の環境バインディング取得関数（起動後に参照する）。 */
  readonly getEnv: () => Bindings;
  /** 現在の DO が担当する planId を返す。 */
  readonly getPlanId: () => string;
  /** 現在の実行対象セッションの役割を返す（AI Gateway メタデータに反映）。 */
  readonly getSessionRole?: () => PiSessionRole;
  /** 登録する Pi 拡張の一覧（計測・Budget Guard・ドメインツール等）。 */
  readonly extensions?: readonly Extension[];
  /** Harness 共通設定。 */
  readonly settings?: HarnessSettings | (() => HarnessSettings | undefined);
  /** 障害レポートの受け口。 */
  readonly onReport?: (report: Report) => void;
  /** 既定モデル設定（省略時は `PI_PLANNER_MODEL`）。 */
  readonly defaultModel?: PiModelProfile;
  /** 既定の最大ターン数（省略時は `DEFAULT_PLANNING_MAX_TURNS`）。 */
  readonly defaultMaxTurns?: number;
}

/**
 * 統合 DO (`TravelAgent`) でホストする `PiHarness` を構築する。
 *
 * `PiHarness` は内部で `openPiSessionStore(storage, { prefix: "pi_" })` を使うため、
 * `AIChatAgent` の SQLite テーブルや Alarm と衝突せず共存できる。
 */
export function createTravelPiHarness(options: CreateTravelPiHarnessOptions): PiHarness {
  const defaultModel = options.defaultModel ?? PI_PLANNER_MODEL;
  const defaultMaxTurns = options.defaultMaxTurns ?? DEFAULT_PLANNING_MAX_TURNS;

  return new PiHarness({
    agentName: "travel-agent",
    defaults: {
      model: { provider: defaultModel.provider, id: defaultModel.id },
      thinkingLevel: defaultModel.thinkingLevel,
      maxTurns: defaultMaxTurns,
    },
    harness: async ({ storage, context, instrument }) => {
      const registry = createRegistry();
      for (const ext of options.extensions ?? []) {
        registry.install(ext);
      }

      const resolveModels = () =>
        createPiModels(options.getEnv(), {
          planId: options.getPlanId(),
          sessionRole: options.getSessionRole?.() ?? "planning",
        });

      return Harness.open(
        storage,
        instrument({
          models: resolveModels,
          registry,
          settings: options.settings,
          onReport:
            options.onReport ??
            ((report) => {
              console.warn(
                `[PiHarness:${options.getPlanId()}] report (${report.kind}):`,
                report.error,
              );
            }),
        }),
        context,
      );
    },
  });
}

/** 統合 DO が保持するセッションロール別の会話 ID マップ。 */
export interface TravelSessionIds {
  planning: PiSessionId | null;
  chat: PiSessionId | null;
}

/** セッションロールごとの既定モデル・ターン数設定を返す。 */
export function sessionConfigForRole(role: PiSessionRole): {
  model: { provider: "google"; modelId: string };
  thinkingLevel: PiModelProfile["thinkingLevel"];
  maxTurns: number;
} {
  if (role === "chat") {
    return {
      model: { provider: PI_CHAT_MODEL.provider, modelId: PI_CHAT_MODEL.id },
      thinkingLevel: PI_CHAT_MODEL.thinkingLevel,
      maxTurns: DEFAULT_CHAT_MAX_TURNS,
    };
  }
  return {
    model: { provider: PI_PLANNER_MODEL.provider, modelId: PI_PLANNER_MODEL.id },
    thinkingLevel: PI_PLANNER_MODEL.thinkingLevel,
    maxTurns: DEFAULT_PLANNING_MAX_TURNS,
  };
}

/**
 * 指定ロール（`planning` / `chat`）専用の `PiSession` を取得または新規作成する。
 * 計画生成とチャットは別会話として分離しつつ、同一 DO 内の共有 `defineDoc` にアクセスできる。
 */
export async function ensureRoleSession(
  harness: PiHarness,
  role: PiSessionRole,
  existingId: PiSessionId | null,
): Promise<{ session: PiSession; created: boolean }> {
  if (existingId) {
    return { session: harness.session(existingId), created: false };
  }
  const config = sessionConfigForRole(role);
  const session = await harness.sessions.create({
    agent: {
      model: config.model,
      thinkingLevel: config.thinkingLevel,
      maxTurns: config.maxTurns,
    },
  });
  return { session, created: true };
}
