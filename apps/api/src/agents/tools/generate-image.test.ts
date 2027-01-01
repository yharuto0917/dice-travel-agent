import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Bindings } from "../../env";
import {
  buildDeterministicImagePrompt,
  deleteGeneratedImageKeys,
  generateItemImage,
  IMAGE_MODEL_ID,
} from "./generate-image";

const mockGenerateContent = vi.fn();

vi.mock("@google/genai", () => ({
  GoogleGenAI: vi.fn(function (this: { models: { generateContent: typeof mockGenerateContent } }) {
    this.models = { generateContent: mockGenerateContent };
  }),
}));

describe("buildDeterministicImagePrompt", () => {
  it("LLM 呼び出しなしで主題を埋め込んだアイソメトリック英語プロンプトを生成する", () => {
    const prompt = buildDeterministicImagePrompt("  富士山と河口湖  ");
    expect(prompt).toContain("富士山と河口湖");
    expect(prompt).toContain("45° top-down isometric miniature 3D cartoon scene");
    expect(prompt).toContain("No sky, no clouds");
  });
});

describe("deleteGeneratedImageKeys", () => {
  it("未採用の R2 key を重複排除してまとめて削除する", async () => {
    const remove = vi.fn(async (_keys: string | string[]) => {});
    await deleteGeneratedImageKeys({ delete: remove }, ["generated/a.png", "generated/a.png", ""]);

    expect(remove).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledWith(["generated/a.png"]);
  });

  it("key が無ければ R2 を呼ばない", async () => {
    const remove = vi.fn(async (_keys: string | string[]) => {});
    await deleteGeneratedImageKeys({ delete: remove }, []);
    expect(remove).not.toHaveBeenCalled();
  });
});

describe("generateItemImage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const dummyEnv = {
    GEMINI_API_KEY: "dummy-key",
    AI_GATEWAY_ACCOUNT_ID: "acc-1",
    AI_GATEWAY_NAME: "dice-travel-agent-stg",
    AI_GATEWAY_TOKEN: "aig-token",
    BUCKET: {
      put: vi.fn(async () => {}),
      delete: vi.fn(async () => {}),
    },
    ASSET_BASE_URL: "https://api.test",
  } as unknown as Bindings;

  it("GEMINI_API_KEY が未設定なら即座に null を返す", async () => {
    const envWithoutKey = { ...dummyEnv, GEMINI_API_KEY: undefined } as unknown as Bindings;
    const res = await generateItemImage(envWithoutKey, "清水寺");
    expect(res).toBeNull();
    expect(mockGenerateContent).not.toHaveBeenCalled();
  });

  it("決定テンプレート + @google/genai 直接呼び出しで画像を生成し R2 へ保存する", async () => {
    mockGenerateContent.mockResolvedValueOnce({
      candidates: [
        {
          content: {
            parts: [{ inlineData: { data: btoa("fake-png-bytes"), mimeType: "image/png" } }],
          },
        },
      ],
    });

    const res = await generateItemImage(dummyEnv, "清水寺");
    expect(res).not.toBeNull();
    expect(res?.prompt).toBe("清水寺");
    expect(res?.url).toMatch(/^https:\/\/api\.test\/assets\/generated\/.+\.png$/);
    expect(mockGenerateContent).toHaveBeenCalledOnce();
    expect(mockGenerateContent).toHaveBeenCalledWith(
      expect.objectContaining({
        model: IMAGE_MODEL_ID,
        contents: expect.stringContaining("清水寺"),
        config: expect.objectContaining({
          responseModalities: ["IMAGE"],
          imageConfig: { aspectRatio: "1:1" },
        }),
      }),
    );
  });

  it("画像が空応答だった場合に1回再試行して成功すれば画像を返す", async () => {
    mockGenerateContent
      .mockResolvedValueOnce({ candidates: [{ content: { parts: [{ text: "no image" }] } }] })
      .mockResolvedValueOnce({
        candidates: [
          {
            content: {
              parts: [{ inlineData: { data: btoa("retry-png"), mimeType: "image/png" } }],
            },
          },
        ],
      });

    const res = await generateItemImage(dummyEnv, "金閣寺");
    expect(res).not.toBeNull();
    expect(mockGenerateContent).toHaveBeenCalledTimes(2);
  });

  it("画像生成が例外を送出した場合も throw せず null を返す", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockGenerateContent.mockRejectedValueOnce(new Error("Network Failure"));

    const res = await generateItemImage(dummyEnv, "嵐山");
    expect(res).toBeNull();
    errSpy.mockRestore();
  });
});
