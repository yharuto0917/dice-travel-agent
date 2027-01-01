import {
  createModels,
  type Model,
  type ModelThinkingLevel,
  type MutableModels,
  mergeHeaders,
  type Provider,
} from "@earendil-works/pi-ai";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import type { Bindings } from "../../env";

/** 現行 PiHarness のバージョン識別子（AI Gateway メタデータ・計測用）。 */
export const PI_HARNESS_VERSION = "1.0.0-alpha";

/** 統合 DO 内で分離管理するセッションの役割。 */
export type PiSessionRole = "planning" | "chat";

/** 実行環境ラベル（AI Gateway メタデータ・D1 集計の切り分け用）。 */
export type HarnessEnvName = "prod" | "stg" | "local" | (string & {});

/** PiHarness におけるモデル・思考レベル定義。 */
export interface PiModelProfile {
  readonly provider: "google";
  readonly id: string;
  readonly thinkingLevel: ModelThinkingLevel;
}

/** 計画生成（日次プランニング・構造化出力）用の既定モデル設定。 */
export const PI_PLANNER_MODEL: PiModelProfile = {
  provider: "google",
  id: "gemini-3.8-flash",
  thinkingLevel: "medium",
};

/** 常駐チャット（質問応答・計画編集提案）用の既定モデル設定。 */
export const PI_CHAT_MODEL: PiModelProfile = {
  provider: "google",
  id: "gemini-3.8-flash",
  thinkingLevel: "low",
};

/** 軽量タスク（要約・補助判定等）用のモデル設定。 */
export const PI_LITE_MODEL: PiModelProfile = {
  provider: "google",
  id: "gemini-3.5-flash-lite",
  thinkingLevel: "low",
};

/** AI Gateway に添付するメタデータ（`cf-aig-metadata` ヘッダ）。 */
export interface AiGatewayMetadata {
  readonly planId: string;
  readonly sessionRole: PiSessionRole;
  readonly env: HarnessEnvName;
  readonly harnessVersion: string;
}

/**
 * 実行環境名（`prod` / `stg` / `local`）を解決する。
 * `HARNESS_ENV` が明示されていればそれを優先し、未設定時は `AI_GATEWAY_NAME` から推定する。
 */
export function resolveHarnessEnv(
  env: Pick<Bindings, "HARNESS_ENV" | "AI_GATEWAY_NAME">,
): HarnessEnvName {
  const explicit = env.HARNESS_ENV?.trim();
  if (explicit) return explicit;
  const gateway = env.AI_GATEWAY_NAME?.trim().toLowerCase() ?? "";
  if (gateway.endsWith("-stg") || gateway.includes("staging")) return "stg";
  if (gateway === "dice-travel-agent") return "prod";
  return "local";
}

/** Cloudflare AI Gateway 経由の Google AI Studio ベース URL を組み立てる。 */
export function buildAiGatewayGoogleBaseUrl(
  env: Pick<Bindings, "AI_GATEWAY_ACCOUNT_ID" | "AI_GATEWAY_NAME">,
): string {
  return `https://gateway.ai.cloudflare.com/v1/${env.AI_GATEWAY_ACCOUNT_ID}/${env.AI_GATEWAY_NAME}/google-ai-studio/v1beta`;
}

/**
 * Cloudflare AI Gateway パススルー呼び出し用のヘッダを組み立てる。
 * - `cf-aig-authorization`: 認証必須 Gateway 用トークン（設定時のみ付与）
 * - `cf-aig-metadata`: 計画・セッション・環境・Harness バージョンの追跡用 JSON
 */
export function buildAiGatewayHeaders(
  env: Pick<Bindings, "AI_GATEWAY_TOKEN">,
  metadata: AiGatewayMetadata,
): Record<string, string> {
  const headers: Record<string, string> = {
    "cf-aig-metadata": JSON.stringify({
      planId: metadata.planId,
      sessionRole: metadata.sessionRole,
      env: metadata.env,
      harnessVersion: metadata.harnessVersion,
    }),
  };
  const token = env.AI_GATEWAY_TOKEN?.trim();
  if (token) {
    headers["cf-aig-authorization"] = `Bearer ${token}`;
  }
  return headers;
}

export interface CreatePiModelsOptions {
  readonly planId: string;
  readonly sessionRole: PiSessionRole;
  readonly harnessVersion?: string;
}

/**
 * `googleProvider()` を Cloudflare AI Gateway パススルー構成でラップした `Provider` を返す。
 * 各モデルの `baseUrl` / `headers` にも Gateway 設定を反映し、確実に Gateway を経由させる。
 */
export function createAiGatewayGoogleProvider(
  env: Pick<
    Bindings,
    "AI_GATEWAY_ACCOUNT_ID" | "AI_GATEWAY_NAME" | "AI_GATEWAY_TOKEN" | "HARNESS_ENV"
  >,
  options: CreatePiModelsOptions,
): Provider<"google-generative-ai"> {
  const baseProvider = googleProvider();
  const baseUrl = buildAiGatewayGoogleBaseUrl(env);
  const metadata: AiGatewayMetadata = {
    planId: options.planId,
    sessionRole: options.sessionRole,
    env: resolveHarnessEnv(env),
    harnessVersion: options.harnessVersion ?? PI_HARNESS_VERSION,
  };
  const gatewayHeaders = buildAiGatewayHeaders(env, metadata);

  const patchModel = (model: Model<"google-generative-ai">): Model<"google-generative-ai"> => ({
    ...model,
    baseUrl,
    headers: { ...model.headers, ...gatewayHeaders },
  });

  const patchedModels = baseProvider.getModels().map(patchModel);

  return {
    ...baseProvider,
    baseUrl,
    headers: mergeHeaders(baseProvider.headers, gatewayHeaders),
    getModels: () => patchedModels,
    getAllModels: () => patchedModels,
    stream: (model, context, streamOptions) =>
      baseProvider.stream(patchModel(model), context, {
        ...streamOptions,
        headers: { ...gatewayHeaders, ...streamOptions?.headers },
      }),
    streamSimple: (model, context, streamOptions) =>
      baseProvider.streamSimple(patchModel(model), context, {
        ...streamOptions,
        headers: { ...gatewayHeaders, ...streamOptions?.headers },
      }),
  };
}

/**
 * Workers バインディングから `PiHarness` 用の `Models` レジストリを構築する。
 * `GEMINI_API_KEY` は `AuthContext` 経由で注入するため `process.env` に依存しない。
 */
export function createPiModels(
  env: Pick<
    Bindings,
    | "AI_GATEWAY_ACCOUNT_ID"
    | "AI_GATEWAY_NAME"
    | "AI_GATEWAY_TOKEN"
    | "GEMINI_API_KEY"
    | "HARNESS_ENV"
  >,
  options: CreatePiModelsOptions,
): MutableModels {
  const models = createModels({
    authContext: {
      env: async (name) => (name === "GEMINI_API_KEY" ? env.GEMINI_API_KEY : undefined),
      fileExists: async () => false,
    },
  });
  models.setProvider(createAiGatewayGoogleProvider(env, options));
  return models;
}
