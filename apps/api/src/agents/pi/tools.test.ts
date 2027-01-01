import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { HookApi, ToolExecutionApi, ToolHookCall } from "@earendil-works/pi-durable";
import type { ImageResult, Lodging, PlanItem, Poi, Restaurant } from "@repo/shared";
import { describe, expect, it, vi } from "vitest";
import {
  allocateEvidenceId,
  type EvidenceDocState,
  resolvePlanItemsFromEvidence,
} from "./evidence-store";
import { buildToolDedupKey, createToolDedupHook, normalizeToolArguments } from "./tool-dedup";
import {
  type ApiClients,
  buildPiDomainTools,
  computeCalculation,
  projectImages,
  projectLodgings,
  projectPois,
  projectRestaurants,
  TOOL_PROJECTION_LIMITS,
} from "./tools";

function createFakeToolApi(docState: EvidenceDocState) {
  return {
    now: () => 1_700_000_000_000,
    commit: async <T>(change: (tx: { doc: () => Promise<EvidenceDocState> }) => Promise<T>) =>
      change({ doc: async () => docState }),
  } as unknown as ToolExecutionApi;
}

describe("pi/evidence-store & 3チャネル射影", () => {
  it("8 ドメインツールがすべて defineTool 化され、生データがモデル出力へ流入しない", async () => {
    const docState: EvidenceDocState = { items: {}, calls: {} };
    const pois: Poi[] = Array.from({ length: 10 }, (_, i) => ({
      id: `p-${i}`,
      name: `スポット${i}`,
      point: { lat: 35.0 + i * 0.01, lng: 135.7 + i * 0.01 },
      category: "観光",
      address: `京都府京都市中京区テスト住所${i}-1-2`,
      rating: 4.5,
      url: `https://example.com/poi/${i}`,
      image: { url: `https://cdn.example.com/poi/${i}.jpg`, alt: `スポット${i}`, generated: false },
      source: "google",
    }));

    const clients = {
      poi: { searchNearby: vi.fn(async () => pois) },
      lodging: { searchHotels: vi.fn(async () => []) },
      restaurant: { searchRestaurants: vi.fn(async () => []) },
      transit: { getDirections: vi.fn(async () => []) },
      weather: { getForecast: vi.fn(async () => []) },
      image: { searchImages: vi.fn(async () => []) },
      geocoding: { geocode: vi.fn(async () => ({ lat: 35.0, lng: 135.7 })) },
    } as unknown as ApiClients;

    const tools = buildPiDomainTools({
      getClients: () => clients,
      getDayKey: () => "day-1",
    });

    expect(tools.map((t) => t.name)).toEqual([
      "touristSpotSearch",
      "hotelSearch",
      "restaurantSearch",
      "transportationSearch",
      "weather",
      "imageSearch",
      "googleMaps",
      "calculate",
    ]);

    const spotTool = tools.find((t) => t.name === "touristSpotSearch");
    expect(spotTool).toBeDefined();
    const res = await spotTool?.execute(
      { lat: 35.01, lng: 135.76 },
      createFakeToolApi(docState),
      BACKGROUND_CONTEXT,
    );

    expect(res && !("kind" in res)).toBe(true);
    if (!res || "kind" in res) return;

    const text = (res.output?.[0] as { type: "text"; text: string } | undefined)?.text ?? "";
    const parsed = JSON.parse(text) as {
      items: Array<Record<string, unknown>>;
      totalFound: number;
    };

    // 上位 6 件のみに射影され、生住所・生 URL・生座標がモデル出力へ流入していないこと
    expect(parsed.totalFound).toBe(10);
    expect(parsed.items).toHaveLength(TOOL_PROJECTION_LIMITS.touristSpotSearch);
    expect(text).not.toContain("京都府京都市中京区");
    expect(text).not.toContain("https://example.com/poi/");
    expect(parsed.items[0]?.evidenceId).toMatch(/^poi:[0-9a-f]{4}$/);

    // 生データは Evidence Store へ格納されていること
    const storedIds = Object.keys(docState.items);
    expect(storedIds).toHaveLength(TOOL_PROJECTION_LIMITS.touristSpotSearch);
    expect(Object.keys(docState.calls)).toHaveLength(1);
  });

  it("射影ヘルパーが必須最小フィールドのみ残す（hotel/restaurant/image）", () => {
    const hotels: Lodging[] = [
      {
        id: "h1",
        name: "テスト旅館",
        point: { lat: 35.0, lng: 135.7 },
        pricePerNight: { amount: 18000, currency: "JPY", approx: true },
        rating: 4.6,
        url: "https://hotel.example.com/1",
        source: "rakuten",
      },
    ];
    const restaurants: Restaurant[] = [
      {
        id: "r1",
        name: "京料理さくら",
        genre: "和食",
        point: { lat: 35.01, lng: 135.77 },
        budget: { amount: 3500, currency: "JPY", approx: true },
        url: "https://rest.example.com/1",
        source: "hotpepper",
      },
    ];
    const images: ImageResult[] = [
      {
        url: "https://images.example.com/full.jpg",
        thumbUrl: "https://images.example.com/thumb.jpg",
        alt: "清水寺の風景",
        author: "Taro",
        authorUrl: "https://unsplash.com/@taro",
        source: "unsplash",
      },
    ];

    expect(projectLodgings(hotels, ["hotel:1111"])).toEqual([
      { evidenceId: "hotel:1111", name: "テスト旅館", pricePerNightJpy: 18000, rating: 4.6 },
    ]);
    expect(projectRestaurants(restaurants, ["rest:2222"])).toEqual([
      { evidenceId: "rest:2222", name: "京料理さくら", genre: "和食", budgetJpy: 3500 },
    ]);
    expect(projectImages(images, ["img:3333"])).toEqual([
      { evidenceId: "img:3333", alt: "清水寺の風景", source: "unsplash" },
    ]);
    expect(projectPois([], [])).toEqual([]);
  });

  it("Evidence ID から座標・住所・URL・画像を復元し、未解決 ID を検出できる", () => {
    const state: EvidenceDocState = { items: {}, calls: {} };
    const poiId = allocateEvidenceId("poi", "kiyomizu", state.items);
    state.items[poiId] = {
      id: poiId,
      kind: "poi",
      label: "kiyomizu",
      summary: "清水寺",
      dayKey: "day-1",
      recordedAt: 1,
      raw: {
        id: "p1",
        name: "清水寺",
        point: { lat: 34.9949, lng: 135.785 },
        address: "京都府京都市東山区清水1-294",
        url: "https://www.kiyomizudera.or.jp/",
        source: "google",
      },
    };

    const items: PlanItem[] = [
      {
        id: "item-1",
        type: "spot",
        title: "清水寺参拝",
        evidenceId: poiId,
      },
      {
        id: "item-2",
        type: "meal",
        title: "架空のレストラン",
        evidenceId: "rest:ffff",
      },
    ];

    const resolved = resolvePlanItemsFromEvidence(items, state);
    expect(resolved.resolvedIds).toEqual([poiId]);
    expect(resolved.unresolvedIds).toEqual(["rest:ffff"]);
    expect(resolved.items[0]?.location).toEqual({
      name: "清水寺",
      address: "京都府京都市東山区清水1-294",
      point: { lat: 34.9949, lng: 135.785 },
    });
    expect(resolved.items[0]?.sourceUrl).toBe("https://www.kiyomizudera.or.jp/");
  });

  it("calculate の純粋ロジックが正しく計算・エラー判定する", () => {
    expect(computeCalculation("sum", [1000, 2500, 500])).toEqual({ result: 4000 });
    expect(computeCalculation("budgetSplit", [30000, 3])).toEqual({ result: 10000 });
    expect("error" in computeCalculation("budgetSplit", [30000, 0])).toBe(true);
    const dist = computeCalculation("distanceKm", [35.6812, 139.7671, 35.0116, 135.7681]);
    expect("result" in dist && dist.result > 350 && dist.result < 400).toBe(true);
  });
});

describe("pi/tool-dedup（beforeTool 日内重複排除）", () => {
  it("座標の微小ブレとデフォルト引数の違いを同一パラメータに正規化する", () => {
    const k1 = normalizeToolArguments("touristSpotSearch", { lat: 35.01161, lng: 135.76812 });
    const k2 = normalizeToolArguments("touristSpotSearch", {
      lng: 135.7684,
      lat: 35.0119,
      radius: 1000,
    });
    expect(k1).toBe(k2);
  });

  it("同一日内の重複呼び出しをブロックして既出 ID・要約のみ返し、別日は通過させる", async () => {
    let currentDayKey = "day-1";
    const dedupKey = buildToolDedupKey("day-1", "touristSpotSearch", {
      lat: 35.012,
      lng: 135.768,
    });
    const docState: EvidenceDocState = {
      items: {},
      calls: {
        [dedupKey]: {
          tool: "touristSpotSearch",
          dayKey: "day-1",
          fingerprint: normalizeToolArguments("touristSpotSearch", { lat: 35.012, lng: 135.768 }),
          summary: "6件の観光スポットを取得",
          evidenceIds: ["poi:1a2b", "poi:3c4d"],
          recordedAt: 1,
        },
      },
    };

    const dedupHook = createToolDedupHook({ getDayKey: () => currentDayKey });
    const beforeTool = (
      dedupHook.handlers as {
        beforeTool: (
          call: ToolHookCall,
          api: HookApi,
          ctx: typeof BACKGROUND_CONTEXT,
        ) => Promise<{ block?: string } | undefined>;
      }
    ).beforeTool;

    const fakeApi = {
      snapshot: async () => docState,
    } as unknown as HookApi;

    const call: ToolHookCall = {
      type: "toolCall",
      id: "c1",
      name: "touristSpotSearch",
      arguments: { lat: 35.0121, lng: 135.7682, radius: 1000 },
    };

    // 同一日内はブロックされ、既出 ID と要約が返る（生データは含まない）
    const blocked = await beforeTool(call, fakeApi, BACKGROUND_CONTEXT);
    expect(blocked?.block).toContain("poi:1a2b, poi:3c4d");
    expect(blocked?.block).toContain("6件の観光スポットを取得");

    // 別日へ移れば通過する
    currentDayKey = "day-2";
    const allowed = await beforeTool(call, fakeApi, BACKGROUND_CONTEXT);
    expect(allowed).toBeUndefined();
  });
});
