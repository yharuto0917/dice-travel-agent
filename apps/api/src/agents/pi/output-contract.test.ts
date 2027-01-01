import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { HookApi, ToolExecutionApi } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { allocateEvidenceId, type EvidenceDocState } from "./evidence-store";
import {
  buildOutputContractTools,
  createOutputContractExtension,
  type OutputContractState,
  validateAndHydrateDay,
} from "./output-contract";

describe("pi/output-contract（finalizeDay / proposePlanEdit + onYield）", () => {
  it("validateAndHydrateDay が Evidence ID を実データへ解決し、未解決 ID を拒否する", () => {
    const evidence: EvidenceDocState = { items: {}, calls: {} };
    const poiId = allocateEvidenceId("poi", "fushimi", evidence.items);
    evidence.items[poiId] = {
      id: poiId,
      kind: "poi",
      label: "fushimi",
      summary: "伏見稲荷大社",
      dayKey: "day-1",
      recordedAt: 1,
      raw: {
        id: "p1",
        name: "伏見稲荷大社",
        point: { lat: 34.9671, lng: 135.7727 },
        address: "京都府京都市伏見区深草薮之内町68",
        url: "https://inari.jp/",
        source: "google",
      },
    };

    const ok = validateAndHydrateDay(
      {
        dayNumber: 1,
        title: "京都南部の名所めぐり",
        items: [
          {
            id: "d1-1",
            type: "spot",
            title: "伏見稲荷大社",
            description: "千本鳥居を歩いて京都らしい景色を楽しみます。",
            startTime: "09:00",
            durationMin: 90,
            evidenceId: poiId,
          },
        ],
      },
      evidence,
    );

    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.resolvedCount).toBe(1);
    expect(ok.day.items[0]?.location?.address).toBe("京都府京都市伏見区深草薮之内町68");
    expect(ok.day.items[0]?.sourceUrl).toBe("https://inari.jp/");

    const ng = validateAndHydrateDay(
      {
        dayNumber: 1,
        items: [
          {
            id: "d1-1",
            type: "spot",
            title: "架空スポット",
            description: "存在しない ID を指定した場合の検証。",
            evidenceId: "poi:dead",
          },
        ],
      },
      evidence,
    );
    expect(ng.ok).toBe(false);
    if (ng.ok) return;
    expect(ng.errors[0]).toContain("poi:dead");
  });

  it("finalizeDay 成功時に OutputContractDoc へ保存し control.terminate=true を返す", async () => {
    const tools = buildOutputContractTools();
    const finalizeDay = tools.find((t) => t.name === "finalizeDay");
    expect(finalizeDay).toBeDefined();

    const contractState: OutputContractState = { finalizedDay: null, pendingEdit: null };
    const api = {
      conversationId: 1,
      now: () => 1000,
      snapshot: async () => ({ items: {}, calls: {} }),
      commit: async <T>(fn: (tx: { doc: () => Promise<OutputContractState> }) => Promise<T>) =>
        fn({ doc: async () => contractState }),
    } as unknown as ToolExecutionApi;

    const res = await finalizeDay?.execute(
      {
        dayNumber: 1,
        title: "初日",
        items: [
          {
            id: "d1-1",
            type: "spot",
            title: "清水寺",
            description: "舞台からの景色を楽しみながら参拝します。",
          },
        ],
      },
      api,
      BACKGROUND_CONTEXT,
    );

    expect(res && !("kind" in res)).toBe(true);
    if (!res || "kind" in res) return;
    expect(res.isError).toBeUndefined();
    expect(res.control?.terminate).toBe(true);
    expect(contractState.finalizedDay).not.toBeNull();
  });

  it("proposePlanEdit は 4 日以上の編集対象を拒否する", async () => {
    const tools = buildOutputContractTools();
    const propose = tools.find((t) => t.name === "proposePlanEdit");
    const api = {
      conversationId: 1,
      now: () => 1000,
      snapshot: async () => ({ items: {}, calls: {} }),
      commit: async () => undefined,
    } as unknown as ToolExecutionApi;

    const res = await propose?.execute(
      {
        summary: "4日分まとめて変更",
        targetDays: [1, 2, 3, 4],
        updatedDays: [],
      },
      api,
      BACKGROUND_CONTEXT,
    );

    expect(res && !("kind" in res)).toBe(true);
    if (!res || "kind" in res) return;
    expect(res.isError).toBe(true);
  });

  it("onYield フックが planning セッションでの finalizeDay 未実行終了を検出し continue を返す", async () => {
    let role: "planning" | "chat" = "planning";
    let contractState: OutputContractState = { finalizedDay: null, pendingEdit: null };

    const ext = createOutputContractExtension({ getSessionRole: () => role });
    const onYield = (
      ext.hooks?.[0]?.handlers as {
        onYield: (
          answer: AssistantMessage,
          api: HookApi,
          ctx: typeof BACKGROUND_CONTEXT,
        ) => Promise<{ kind: "continue"; continue: string } | undefined>;
      }
    ).onYield;

    const api = {
      conversationId: 1,
      snapshot: async () => contractState,
    } as unknown as HookApi;

    const dummyAnswer = { role: "assistant", content: [] } as unknown as AssistantMessage;

    // planning かつ未確定 -> continue で finalizeDay を強制
    const forced = await onYield(dummyAnswer, api, BACKGROUND_CONTEXT);
    expect(forced?.kind).toBe("continue");
    expect(forced?.continue).toContain("finalizeDay");

    // 確定済みならそのまま終了を許可
    contractState = { finalizedDay: { dayNumber: 1, items: [] }, pendingEdit: null };
    expect(await onYield(dummyAnswer, api, BACKGROUND_CONTEXT)).toBeUndefined();

    // chat セッションでは平文応答を許可
    role = "chat";
    contractState = { finalizedDay: null, pendingEdit: null };
    expect(await onYield(dummyAnswer, api, BACKGROUND_CONTEXT)).toBeUndefined();
  });
});
