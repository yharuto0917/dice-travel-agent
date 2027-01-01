import type { JsonValue } from "@earendil-works/chord/json";
import {
  defineExtension,
  defineTool,
  type Extension,
  type JsonObject,
  type ToolExecutionApi,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { arr, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type {
  GeoPoint,
  ImageResult,
  Lodging,
  Poi,
  Restaurant,
  TransportLeg,
  WeatherDaily,
} from "@repo/shared";
import { createClients } from "../../clients";
import type { Bindings } from "../../env";
import { allocateEvidenceId, EvidenceDoc, type EvidenceKind } from "./evidence-store";
import { buildToolDedupKey, createToolDedupHook, normalizeToolArguments } from "./tool-dedup";

export type ApiClients = ReturnType<typeof createClients>;

/** モデルへ返す各ツールの最大件数（トークン肥大を防ぐ射影上限）。 */
export const TOOL_PROJECTION_LIMITS = {
  touristSpotSearch: 6,
  hotelSearch: 5,
  restaurantSearch: 6,
  transportationSearch: 3,
  weather: 7,
  imageSearch: 4,
} as const;

export interface PiDomainToolsOptions {
  /** 外部 API クライアント群を返す（テストでモック差し替え可能）。 */
  readonly getClients: () => ApiClients;
  /** 日内重複排除のスコープキーを返す（例: `"day-1"`, `"chat"`）。 */
  readonly getDayKey: () => string;
}

/** ツール実行結果の UI 向け `details` 共通構造。 */
export interface DomainToolDetails extends JsonObject {
  readonly tool: string;
  readonly count: number;
  readonly totalFound: number;
  readonly evidenceIds: string[];
}

const genericStructuredListSchema = obj({
  items: arr(obj({}, { open: true })),
  totalFound: num(),
});

const genericStructuredObjectSchema = obj({}, { open: true });

/** Evidence Store へ生データを原子コミットし、同時に重複排除キャッシュを記録する。 */
async function storeEvidenceBatch<TRaw>(
  api: ToolExecutionApi<DomainToolDetails>,
  ctx: Parameters<ToolExecutionApi["commit"]>[1],
  params: {
    readonly tool: string;
    readonly kind: EvidenceKind;
    readonly dayKey: string;
    readonly rawArgs: JsonObject;
    readonly records: readonly {
      readonly seed: string;
      readonly summary: string;
      readonly raw: TRaw;
    }[];
    readonly callSummary: string;
  },
): Promise<string[]> {
  const dedupKey = buildToolDedupKey(params.dayKey, params.tool, params.rawArgs);
  const fingerprint = normalizeToolArguments(params.tool, params.rawArgs);
  const now = api.now();

  return await api.commit(async (tx) => {
    const doc = await tx.doc(EvidenceDoc);
    const ids: string[] = [];

    for (const rec of params.records) {
      const id = allocateEvidenceId(params.kind, rec.seed, doc.items);
      doc.items[id] = {
        id,
        kind: params.kind,
        label: rec.seed,
        summary: rec.summary,
        raw: rec.raw as unknown as JsonValue,
        dayKey: params.dayKey,
        recordedAt: now,
      };
      ids.push(id);
    }

    doc.calls[dedupKey] = {
      tool: params.tool,
      dayKey: params.dayKey,
      fingerprint,
      summary: params.callSummary,
      evidenceIds: ids,
      recordedAt: now,
    };

    return ids;
  }, ctx);
}

/** 1. 観光スポット検索（`touristSpotSearch`） */
export function projectPois(
  pois: readonly Poi[],
  ids: readonly string[],
): Array<{
  evidenceId: string;
  name: string;
  category?: string;
  rating?: number;
  priceLevel?: number;
}> {
  return pois.map((p, i) => ({
    evidenceId: ids[i] ?? "",
    name: p.name,
    ...(p.category ? { category: p.category } : {}),
    ...(p.rating !== undefined ? { rating: p.rating } : {}),
    ...(p.priceLevel !== undefined ? { priceLevel: p.priceLevel } : {}),
  }));
}

/** 2. 宿泊施設検索（`hotelSearch`） */
export function projectLodgings(
  hotels: readonly Lodging[],
  ids: readonly string[],
): Array<{
  evidenceId: string;
  name: string;
  pricePerNightJpy?: number;
  rating?: number;
}> {
  return hotels.map((h, i) => ({
    evidenceId: ids[i] ?? "",
    name: h.name,
    ...(h.pricePerNight?.amount !== undefined ? { pricePerNightJpy: h.pricePerNight.amount } : {}),
    ...(h.rating !== undefined ? { rating: h.rating } : {}),
  }));
}

/** 3. 飲食店検索（`restaurantSearch`） */
export function projectRestaurants(
  restaurants: readonly Restaurant[],
  ids: readonly string[],
): Array<{
  evidenceId: string;
  name: string;
  genre?: string;
  budgetJpy?: number;
}> {
  return restaurants.map((r, i) => ({
    evidenceId: ids[i] ?? "",
    name: r.name,
    ...(r.genre ? { genre: r.genre } : {}),
    ...(r.budget?.amount !== undefined ? { budgetJpy: r.budget.amount } : {}),
  }));
}

/** 4. 移動経路検索（`transportationSearch`） */
export function projectTransportLegs(
  legs: readonly TransportLeg[],
  ids: readonly string[],
): Array<{
  evidenceId: string;
  mode: TransportLeg["mode"];
  fromName: string;
  toName: string;
  durationMin?: number;
  distanceKm?: number;
  costJpy?: number;
}> {
  return legs.map((l, i) => ({
    evidenceId: ids[i] ?? "",
    mode: l.mode,
    fromName: l.fromName,
    toName: l.toName,
    ...(l.durationMin !== undefined ? { durationMin: l.durationMin } : {}),
    ...(l.distanceKm !== undefined ? { distanceKm: Math.round(l.distanceKm * 10) / 10 } : {}),
    ...(l.cost?.amount !== undefined ? { costJpy: l.cost.amount } : {}),
  }));
}

/** 5. 天気予報検索（`weather`） */
export function projectWeather(
  days: readonly WeatherDaily[],
  ids: readonly string[],
): Array<{
  evidenceId: string;
  date: string;
  condition?: string;
  tempMaxC?: number;
  tempMinC?: number;
  precipitationProbPct?: number;
}> {
  return days.map((w, i) => ({
    evidenceId: ids[i] ?? "",
    date: w.date,
    ...(w.condition ? { condition: w.condition } : {}),
    ...(w.tempMaxC !== undefined ? { tempMaxC: w.tempMaxC } : {}),
    ...(w.tempMinC !== undefined ? { tempMinC: w.tempMinC } : {}),
    ...(w.precipitationProbPct !== undefined
      ? { precipitationProbPct: w.precipitationProbPct }
      : {}),
  }));
}

/** 6. 画像検索（`imageSearch`） */
export function projectImages(
  images: readonly ImageResult[],
  ids: readonly string[],
): Array<{
  evidenceId: string;
  alt?: string;
  source: ImageResult["source"];
}> {
  return images.map((img, i) => ({
    evidenceId: ids[i] ?? "",
    ...(img.alt ? { alt: img.alt.slice(0, 80) } : {}),
    source: img.source,
  }));
}

/**
 * 全 8 ドメインツールを `pi-durable` の `defineTool` + `@earendil-works/pi-schema` で構築する（#119）。
 * モデルへは最小射影＋Evidence ID のみ返し、生データ（座標詳細・住所・URL・帰属情報等）は
 * 共有 `EvidenceDoc` へ原子コミットする。
 */
export function buildPiDomainTools(options: PiDomainToolsOptions): ToolRegistration[] {
  const touristSpotSearch = defineTool({
    name: "touristSpotSearch",
    description:
      "Search for tourist spots, sightseeing locations, or points of interest near a specific location. Returns compact summaries with evidenceId references.",
    replay: "safe",
    parameters: obj({
      lat: num({ description: "Latitude of the center point" }),
      lng: num({ description: "Longitude of the center point" }),
      radius: opt(num({ description: "Search radius in meters (default: 1000)" })),
    }),
    structuredOutputSchema: genericStructuredListSchema,
    async execute(args, api, ctx) {
      const radius = args.radius ?? 1000;
      const all = await options.getClients().poi.searchNearby(args.lat, args.lng, radius);
      const top = all.slice(0, TOOL_PROJECTION_LIMITS.touristSpotSearch);
      const ids = await storeEvidenceBatch(api as ToolExecutionApi<DomainToolDetails>, ctx, {
        tool: "touristSpotSearch",
        kind: "poi",
        dayKey: options.getDayKey(),
        rawArgs: args as unknown as JsonObject,
        records: top.map((p) => ({
          seed: `${p.id || p.name}`,
          summary: `${p.name}${p.category ? ` (${p.category})` : ""}`,
          raw: p,
        })),
        callSummary: `${top.length}件の観光スポットを取得（上位: ${
          top
            .slice(0, 3)
            .map((p) => p.name)
            .join(" / ") || "なし"
        }）`,
      });
      const projected = projectPois(top, ids);
      return {
        output: [
          { type: "text", text: JSON.stringify({ items: projected, totalFound: all.length }) },
        ],
        structuredOutput: { items: projected, totalFound: all.length },
        details: {
          tool: "touristSpotSearch",
          count: projected.length,
          totalFound: all.length,
          evidenceIds: ids,
        },
      };
    },
  });

  const hotelSearch = defineTool({
    name: "hotelSearch",
    description:
      "Search for hotels or lodging near a specific location. Returns compact summaries with evidenceId references.",
    replay: "safe",
    parameters: obj({
      lat: num({ description: "Latitude of the center point" }),
      lng: num({ description: "Longitude of the center point" }),
      radiusKm: opt(num({ description: "Search radius in kilometers (default: 3.0)" })),
    }),
    structuredOutputSchema: genericStructuredListSchema,
    async execute(args, api, ctx) {
      const radiusKm = args.radiusKm ?? 3.0;
      const all = await options.getClients().lodging.searchHotels(args.lat, args.lng, radiusKm);
      const top = all.slice(0, TOOL_PROJECTION_LIMITS.hotelSearch);
      const ids = await storeEvidenceBatch(api as ToolExecutionApi<DomainToolDetails>, ctx, {
        tool: "hotelSearch",
        kind: "hotel",
        dayKey: options.getDayKey(),
        rawArgs: args as unknown as JsonObject,
        records: top.map((h) => ({
          seed: `${h.id || h.name}`,
          summary: h.name,
          raw: h,
        })),
        callSummary: `${top.length}件の宿泊施設を取得（上位: ${
          top
            .slice(0, 3)
            .map((h) => h.name)
            .join(" / ") || "なし"
        }）`,
      });
      const projected = projectLodgings(top, ids);
      return {
        output: [
          { type: "text", text: JSON.stringify({ items: projected, totalFound: all.length }) },
        ],
        structuredOutput: { items: projected, totalFound: all.length },
        details: {
          tool: "hotelSearch",
          count: projected.length,
          totalFound: all.length,
          evidenceIds: ids,
        },
      };
    },
  });

  const restaurantSearch = defineTool({
    name: "restaurantSearch",
    description:
      "Search for restaurants near a specific location. Returns compact summaries with evidenceId references.",
    replay: "safe",
    parameters: obj({
      lat: num({ description: "Latitude of the center point" }),
      lng: num({ description: "Longitude of the center point" }),
      range: opt(
        num({ minimum: 1, maximum: 5, description: "Search range scale 1-5 (default: 3)" }),
      ),
      count: opt(
        num({ minimum: 1, maximum: 20, description: "Max results to fetch (default: 10)" }),
      ),
    }),
    structuredOutputSchema: genericStructuredListSchema,
    async execute(args, api, ctx) {
      const range = (args.range ?? 3) as 1 | 2 | 3 | 4 | 5;
      const count = args.count ?? 10;
      const all = await options
        .getClients()
        .restaurant.searchRestaurants(args.lat, args.lng, range, count);
      const top = all.slice(0, TOOL_PROJECTION_LIMITS.restaurantSearch);
      const ids = await storeEvidenceBatch(api as ToolExecutionApi<DomainToolDetails>, ctx, {
        tool: "restaurantSearch",
        kind: "rest",
        dayKey: options.getDayKey(),
        rawArgs: args as unknown as JsonObject,
        records: top.map((r) => ({
          seed: `${r.id || r.name}`,
          summary: `${r.name}${r.genre ? ` (${r.genre})` : ""}`,
          raw: r,
        })),
        callSummary: `${top.length}件の飲食店を取得（上位: ${
          top
            .slice(0, 3)
            .map((r) => r.name)
            .join(" / ") || "なし"
        }）`,
      });
      const projected = projectRestaurants(top, ids);
      return {
        output: [
          { type: "text", text: JSON.stringify({ items: projected, totalFound: all.length }) },
        ],
        structuredOutput: { items: projected, totalFound: all.length },
        details: {
          tool: "restaurantSearch",
          count: projected.length,
          totalFound: all.length,
          evidenceIds: ids,
        },
      };
    },
  });

  const transportationSearch = defineTool({
    name: "transportationSearch",
    description:
      "Get directions and transit routes between two locations. Returns compact route legs with evidenceId references.",
    replay: "safe",
    parameters: obj({
      from: obj({ lat: num(), lng: num() }, { description: "Starting location coordinates" }),
      to: obj({ lat: num(), lng: num() }, { description: "Destination coordinates" }),
      fromName: str({ description: "Name of the starting location" }),
      toName: str({ description: "Name of the destination" }),
      mode: opt(
        oneOf(["transit", "driving", "walking", "bicycling", "other"], {
          description: "Travel mode (default: transit)",
        }),
      ),
    }),
    structuredOutputSchema: genericStructuredListSchema,
    async execute(args, api, ctx) {
      const mappedMode =
        args.mode === "driving"
          ? "car"
          : args.mode === "walking"
            ? "walk"
            : args.mode === "bicycling"
              ? "bicycle"
              : args.mode === "other"
                ? "other"
                : "transit";
      const all = await options
        .getClients()
        .transit.getDirections(args.from, args.to, args.fromName, args.toName, mappedMode);
      const top = all.slice(0, TOOL_PROJECTION_LIMITS.transportationSearch);
      const ids = await storeEvidenceBatch(api as ToolExecutionApi<DomainToolDetails>, ctx, {
        tool: "transportationSearch",
        kind: "transit",
        dayKey: options.getDayKey(),
        rawArgs: args as unknown as JsonObject,
        records: top.map((l, idx) => ({
          seed: `${l.fromName}->${l.toName}:${l.mode}:${idx}`,
          summary: `${l.fromName}→${l.toName} (${l.mode}${l.durationMin ? ` ${l.durationMin}分` : ""})`,
          raw: l,
        })),
        callSummary: `${args.fromName}→${args.toName} の移動経路 ${top.length}件`,
      });
      const projected = projectTransportLegs(top, ids);
      return {
        output: [
          { type: "text", text: JSON.stringify({ items: projected, totalFound: all.length }) },
        ],
        structuredOutput: { items: projected, totalFound: all.length },
        details: {
          tool: "transportationSearch",
          count: projected.length,
          totalFound: all.length,
          evidenceIds: ids,
        },
      };
    },
  });

  const weather = defineTool({
    name: "weather",
    description: "Get daily weather forecast for a location.",
    replay: "safe",
    parameters: obj({
      lat: num({ description: "Latitude of the location" }),
      lng: num({ description: "Longitude of the location" }),
    }),
    structuredOutputSchema: genericStructuredListSchema,
    async execute(args, api, ctx) {
      const all = await options.getClients().weather.getForecast(args.lat, args.lng);
      const top = all.slice(0, TOOL_PROJECTION_LIMITS.weather);
      const ids = await storeEvidenceBatch(api as ToolExecutionApi<DomainToolDetails>, ctx, {
        tool: "weather",
        kind: "weather",
        dayKey: options.getDayKey(),
        rawArgs: args as unknown as JsonObject,
        records: top.map((w) => ({
          seed: `${args.lat.toFixed(2)},${args.lng.toFixed(2)}:${w.date}`,
          summary: `${w.date} ${w.condition ?? ""}`.trim(),
          raw: w,
        })),
        callSummary: `${top.length}日分の天気予報を取得`,
      });
      const projected = projectWeather(top, ids);
      return {
        output: [
          { type: "text", text: JSON.stringify({ items: projected, totalFound: all.length }) },
        ],
        structuredOutput: { items: projected, totalFound: all.length },
        details: {
          tool: "weather",
          count: projected.length,
          totalFound: all.length,
          evidenceIds: ids,
        },
      };
    },
  });

  const imageSearch = defineTool({
    name: "imageSearch",
    description:
      "Search for stock images related to a query. Returns compact image references (evidenceId) without raw URLs.",
    replay: "safe",
    parameters: obj({
      query: str({ description: "Search query for the image" }),
      limit: opt(num({ description: "Number of images to return (default: 5)" })),
    }),
    structuredOutputSchema: genericStructuredListSchema,
    async execute(args, api, ctx) {
      const limit = args.limit ?? 5;
      const all = await options.getClients().image.searchImages(args.query, limit);
      const top = all.slice(0, TOOL_PROJECTION_LIMITS.imageSearch);
      const ids = await storeEvidenceBatch(api as ToolExecutionApi<DomainToolDetails>, ctx, {
        tool: "imageSearch",
        kind: "img",
        dayKey: options.getDayKey(),
        rawArgs: args as unknown as JsonObject,
        records: top.map((img, idx) => ({
          seed: `${args.query}:${idx}:${img.url}`,
          summary: img.alt || args.query,
          raw: img,
        })),
        callSummary: `「${args.query}」の画像候補 ${top.length}件`,
      });
      const projected = projectImages(top, ids);
      return {
        output: [
          { type: "text", text: JSON.stringify({ items: projected, totalFound: all.length }) },
        ],
        structuredOutput: { items: projected, totalFound: all.length },
        details: {
          tool: "imageSearch",
          count: projected.length,
          totalFound: all.length,
          evidenceIds: ids,
        },
      };
    },
  });

  const googleMaps = defineTool({
    name: "googleMaps",
    description: "Geocode a search query or address into latitude and longitude coordinates.",
    replay: "safe",
    parameters: obj({
      query: str({ description: "Location name or address to geocode" }),
    }),
    structuredOutputSchema: genericStructuredObjectSchema,
    async execute(args, api, ctx) {
      const point: GeoPoint | null = await options.getClients().geocoding.geocode(args.query);
      const records = point
        ? [
            {
              seed: args.query,
              summary: `${args.query} (${point.lat.toFixed(4)}, ${point.lng.toFixed(4)})`,
              raw: { query: args.query, point },
            },
          ]
        : [];
      const ids = await storeEvidenceBatch(api as ToolExecutionApi<DomainToolDetails>, ctx, {
        tool: "googleMaps",
        kind: "geo",
        dayKey: options.getDayKey(),
        rawArgs: args as unknown as JsonObject,
        records,
        callSummary: point
          ? `${args.query} -> (${point.lat.toFixed(4)}, ${point.lng.toFixed(4)})`
          : `${args.query} -> 見つからず`,
      });
      const projected: JsonObject = point
        ? { evidenceId: ids[0] ?? "", query: args.query, lat: point.lat, lng: point.lng }
        : { query: args.query, found: false };
      return {
        output: [{ type: "text", text: JSON.stringify(projected) }],
        structuredOutput: projected,
        details: {
          tool: "googleMaps",
          count: point ? 1 : 0,
          totalFound: point ? 1 : 0,
          evidenceIds: ids,
        },
      };
    },
  });

  const calculate = defineTool({
    name: "calculate",
    description: "Perform calculations like sum, budget split, or distanceKm.",
    replay: "safe",
    parameters: obj({
      op: oneOf(["sum", "budgetSplit", "distanceKm"], {
        description: "Operation to perform",
      }),
      values: arr(num(), { description: "Array of numeric values to use in calculation" }),
    }),
    structuredOutputSchema: genericStructuredObjectSchema,
    async execute(args, api, ctx) {
      const computed = computeCalculation(args.op, args.values);
      if ("error" in computed) {
        return {
          output: [{ type: "text", text: JSON.stringify(computed) }],
          structuredOutput: computed,
          isError: true,
          details: { tool: "calculate", count: 0, totalFound: 0, evidenceIds: [] },
        };
      }
      const ids = await storeEvidenceBatch(api as ToolExecutionApi<DomainToolDetails>, ctx, {
        tool: "calculate",
        kind: "calc",
        dayKey: options.getDayKey(),
        rawArgs: args as unknown as JsonObject,
        records: [
          {
            seed: `${args.op}:${args.values.join(",")}`,
            summary: `${args.op} = ${computed.result}`,
            raw: { op: args.op, values: args.values, result: computed.result },
          },
        ],
        callSummary: `${args.op} = ${computed.result}`,
      });
      const projected = { evidenceId: ids[0] ?? "", op: args.op, result: computed.result };
      return {
        output: [{ type: "text", text: JSON.stringify(projected) }],
        structuredOutput: projected,
        details: {
          tool: "calculate",
          count: 1,
          totalFound: 1,
          evidenceIds: ids,
        },
      };
    },
  });

  return [
    touristSpotSearch,
    hotelSearch,
    restaurantSearch,
    transportationSearch,
    weather,
    imageSearch,
    googleMaps,
    calculate,
  ] as unknown as ToolRegistration[];
}

/** 計算ツールの純粋ロジック。 */
export function computeCalculation(
  op: "sum" | "budgetSplit" | "distanceKm",
  values: readonly number[],
): { result: number } | { error: string } {
  switch (op) {
    case "sum":
      return { result: values.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0) };
    case "budgetSplit":
      if (values.length < 2 || !values[1] || !Number.isFinite(values[1])) {
        return { error: "budgetSplit requires total and non-zero finite divisor" };
      }
      return { result: (values[0] ?? 0) / values[1] };
    case "distanceKm": {
      if (
        values.length < 4 ||
        values[0] === undefined ||
        values[1] === undefined ||
        values[2] === undefined ||
        values[3] === undefined ||
        !Number.isFinite(values[0]) ||
        !Number.isFinite(values[1]) ||
        !Number.isFinite(values[2]) ||
        !Number.isFinite(values[3])
      ) {
        return { error: "distanceKm requires finite lat1, lng1, lat2, lng2" };
      }
      const [lat1, lng1, lat2, lng2] = values;
      const R = 6371;
      const dLat = ((lat2 - lat1) * Math.PI) / 180;
      const dLng = ((lng2 - lng1) * Math.PI) / 180;
      const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos((lat1 * Math.PI) / 180) *
          Math.cos((lat2 * Math.PI) / 180) *
          Math.sin(dLng / 2) *
          Math.sin(dLng / 2);
      const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
      return { result: Math.round(R * c * 100) / 100 };
    }
  }
}

/**
 * 全 8 ドメインツール + `beforeTool` 日内重複排除フックを束ねた Pi 拡張（#119）。
 */
export function createDomainToolsExtension(options: {
  readonly getEnv: () => Bindings;
  readonly getDayKey: () => string;
  readonly getClients?: () => ApiClients;
}): Extension {
  const getClients = options.getClients ?? (() => createClients(options.getEnv()));
  return defineExtension({
    name: "tabidice.domain-tools",
    tools: buildPiDomainTools({ getClients, getDayKey: options.getDayKey }),
    hooks: [createToolDedupHook({ getDayKey: options.getDayKey })],
  });
}
