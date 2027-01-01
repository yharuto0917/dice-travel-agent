import { GoogleGenAI } from "@google/genai";
import type { Bindings } from "../../env";
import { buildAiGatewayGoogleBaseUrl } from "../pi/models";
import type { GeneratedImage } from "./context";

/** 画像生成モデル（#18 / #127）。 */
export const IMAGE_MODEL_ID = "gemini-3.1-flash-image";

/** 空応答で再試行するまでの待ち（ms）。即時再投入は同じ結果を引きやすいため間を置く。 */
const EMPTY_IMAGE_RETRY_DELAY_MS = 400;

/**
 * 主題（場所名・体験名など）から、アイソメトリック・ミニチュア風の英語プロンプトを
 * LLM や Web 検索を一切使わずに決定的に組み立てる（#127）。
 *
 * 旧実装は画像 1 枚ごとに Supervisor モデル + `high` thinking + `google_search` + 3 ステップを
 * 消費しており最大のトークン浪費源だったため、決定的テンプレートへ置き換えてトークン消費を 0 にした。
 */
export function buildDeterministicImagePrompt(subject: string): string {
  const sanitized = subject.trim().replace(/\s+/g, " ");
  return (
    "Present a clear, 45° top-down isometric miniature 3D cartoon scene built on a perfect square base, " +
    `featuring [A high-angle bird's-eye view of ${sanitized}, highlighting its signature landmarks, ` +
    "architecture, local atmosphere, and surrounding scenery neatly arranged within a square-shaped miniature base, " +
    "illuminated by warm, balanced daylight with gentle cinematic shadows and crisp architectural detail.]. " +
    "Use soft, refined textures with realistic PBR materials and gentle, lifelike lighting and shadows. " +
    "Use a clean, minimalistic composition with a muted, solid-colored background. " +
    "No sky, no clouds, and no external environment beyond the square miniature base. No text or watermarks."
  );
}

/** base64 文字列を `Uint8Array` へ変換する（Workers / Node 両対応）。 */
function decodeBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** `@google/genai` の `GenerateContentResponse` から最初のインライン画像を抽出する。 */
function extractInlineImage(response: {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        inlineData?: { data?: string; mimeType?: string };
      }>;
    };
  }>;
}): { bytes: Uint8Array; mimeType: string } | null {
  const parts = response.candidates?.[0]?.content?.parts ?? [];
  for (const part of parts) {
    const data = part.inlineData?.data;
    if (data && data.length > 0) {
      return {
        bytes: decodeBase64(data),
        mimeType: part.inlineData?.mimeType || "image/png",
      };
    }
  }
  return null;
}

/** AI Gateway パススルー設定済みの `@google/genai` クライアントを生成する。 */
export function createImageGenAiClient(
  env: Pick<
    Bindings,
    "GEMINI_API_KEY" | "AI_GATEWAY_ACCOUNT_ID" | "AI_GATEWAY_NAME" | "AI_GATEWAY_TOKEN"
  >,
): GoogleGenAI {
  const headers: Record<string, string> = {};
  const token = env.AI_GATEWAY_TOKEN?.trim();
  if (token) {
    headers["cf-aig-authorization"] = `Bearer ${token}`;
  }

  const baseUrl =
    env.AI_GATEWAY_ACCOUNT_ID && env.AI_GATEWAY_NAME ? buildAiGatewayGoogleBaseUrl(env) : undefined;

  return new GoogleGenAI({
    apiKey: env.GEMINI_API_KEY ?? "",
    httpOptions: {
      fetch: globalThis.fetch,
      ...(baseUrl ? { baseUrl, apiVersion: "" } : {}),
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    },
  });
}

/**
 * 主題（アイテム名・場所名など）から1枚の画像を生成して R2 に保存し、配信URLを返す（#18 / #127）。
 *
 * - プロンプト拡張の LLM / Google Search 呼び出しを廃止し、{@link buildDeterministicImagePrompt} を使用
 * - 画像生成は `pi-ai` と共通の `@google/genai` を直接呼び出し（AI Gateway パススルー経由）
 * - 認証鍵（GEMINI_API_KEY）未設定時や生成失敗時は null を返し、呼び出し側は画像なしで続行する
 */
export async function generateItemImage(
  env: Bindings,
  subject: string,
  abortSignal?: AbortSignal,
): Promise<GeneratedImage | null> {
  if (!env.GEMINI_API_KEY) return null;
  abortSignal?.throwIfAborted();

  const imagePrompt = buildDeterministicImagePrompt(subject);
  const client = createImageGenAiClient(env);

  const requestOnce = async () => {
    const response = await client.models.generateContent({
      model: IMAGE_MODEL_ID,
      contents: imagePrompt,
      config: {
        responseModalities: ["IMAGE"],
        imageConfig: { aspectRatio: "1:1" },
        ...(abortSignal ? { abortSignal } : {}),
      },
    });
    return extractInlineImage(response);
  };

  try {
    abortSignal?.throwIfAborted();

    let extracted = await requestOnce();
    if (!extracted) {
      console.warn(`[generateItemImage] 画像が空応答だったため再試行します (${subject})`);
      await new Promise((resolve) => setTimeout(resolve, EMPTY_IMAGE_RETRY_DELAY_MS));
      abortSignal?.throwIfAborted();
      extracted = await requestOnce();
    }
    if (!extracted) return null;

    const ext =
      extracted.mimeType === "image/jpeg"
        ? "jpg"
        : extracted.mimeType === "image/webp"
          ? "webp"
          : "png";
    const key = `generated/${crypto.randomUUID()}.${ext}`;
    await env.BUCKET.put(key, extracted.bytes, {
      httpMetadata: {
        contentType: extracted.mimeType,
        cacheControl: "public, max-age=31536000, immutable",
      },
    });
    if (abortSignal?.aborted) {
      await env.BUCKET.delete(key);
      abortSignal.throwIfAborted();
    }

    const base = env.ASSET_BASE_URL || "http://localhost:8787";
    return { url: `${base}/assets/${key}`, r2Key: key, prompt: subject };
  } catch (error) {
    abortSignal?.throwIfAborted();
    const isRateLimit =
      (error as { status?: number })?.status === 429 ||
      String(error).includes("429") ||
      String(error).includes("RESOURCE_EXHAUSTED");
    if (isRateLimit) {
      console.warn(
        `[generateItemImage] レート制限 (429 / RESOURCE_EXHAUSTED) を検知しました (${subject}):`,
        error,
      );
    } else {
      console.error("[generateItemImage] Error:", error);
    }
    return null;
  }
}

/** 未採用の生成画像をまとめて削除する。R2 の複数 key delete は原子的でなくても冪等。 */
export async function deleteGeneratedImageKeys(
  bucket: { delete: (keys: string | string[]) => Promise<void> },
  keys: string[],
): Promise<void> {
  const unique = [...new Set(keys.filter(Boolean))];
  if (unique.length === 0) return;
  await bucket.delete(unique);
}
