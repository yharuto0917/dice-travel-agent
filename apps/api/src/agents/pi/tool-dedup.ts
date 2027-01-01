import { hook, ToolTask } from "@earendil-works/pi-durable";
import { EvidenceDoc, shortHashHex } from "./evidence-store";

/** 重複排除の対象外とするツール（計算ツールは軽量かつ純粋なため除外可能だが、同一引数ならキャッシュ可）。 */
const NON_DEDUP_TOOLS = new Set<string>([]);

/** 座標を小数点 3 桁（約 110m 粒度）に丸め、微小な座標ブレによる重複検索を防ぐ。 */
function roundCoord(value: unknown): unknown {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.round(value * 1000) / 1000
    : value;
}

/** 任意の JSON 値をキー順序に依存しない正規化値へ変換する。 */
function canonicalizeValue(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "string") return value.trim().toLowerCase();
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const normalized = canonicalizeValue((value as Record<string, unknown>)[key]);
      if (normalized !== undefined) out[key] = normalized;
    }
    return out;
  }
  return value;
}

/**
 * ツール種別ごとのデフォルト値補完・座標丸め・文字列正規化を行ったパラメータ JSON を生成する。
 */
export function normalizeToolArguments(
  toolName: string,
  rawArgs: Readonly<Record<string, unknown>>,
): string {
  const args: Record<string, unknown> = { ...rawArgs };

  switch (toolName) {
    case "touristSpotSearch":
      args.lat = roundCoord(args.lat);
      args.lng = roundCoord(args.lng);
      args.radius = typeof args.radius === "number" ? Math.round(args.radius) : 1000;
      break;
    case "hotelSearch":
      args.lat = roundCoord(args.lat);
      args.lng = roundCoord(args.lng);
      args.radiusKm = typeof args.radiusKm === "number" ? Math.round(args.radiusKm * 10) / 10 : 3.0;
      break;
    case "restaurantSearch":
      args.lat = roundCoord(args.lat);
      args.lng = roundCoord(args.lng);
      args.range = typeof args.range === "number" ? Math.round(args.range) : 3;
      args.count = typeof args.count === "number" ? Math.round(args.count) : 10;
      break;
    case "transportationSearch": {
      const from = args.from as Record<string, unknown> | undefined;
      const to = args.to as Record<string, unknown> | undefined;
      if (from) args.from = { lat: roundCoord(from.lat), lng: roundCoord(from.lng) };
      if (to) args.to = { lat: roundCoord(to.lat), lng: roundCoord(to.lng) };
      args.mode = typeof args.mode === "string" ? args.mode : "transit";
      break;
    }
    case "weather":
      args.lat = roundCoord(args.lat);
      args.lng = roundCoord(args.lng);
      break;
    case "imageSearch":
      args.limit = typeof args.limit === "number" ? Math.round(args.limit) : 5;
      break;
    default:
      break;
  }

  return JSON.stringify(canonicalizeValue(args));
}

/** 日内重複排除キーを組み立てる。 */
export function buildToolDedupKey(
  dayKey: string,
  toolName: string,
  args: Readonly<Record<string, unknown>>,
): string {
  const normalized = normalizeToolArguments(toolName, args);
  return `${dayKey}:${toolName}:${shortHashHex(normalized)}`;
}

/**
 * `ToolTask` の `beforeTool` フックを構築する（#119）。
 * 同一日内（`getDayKey()`）に正規化後パラメータが一致する既出呼び出しが存在する場合、
 * 外部 API を再呼び出しせず、既出の Evidence ID と最小要約だけを返却してブロックする。
 */
export function createToolDedupHook(options: { readonly getDayKey: () => string }) {
  return hook(ToolTask, {
    async beforeTool(call, api, ctx) {
      if (NON_DEDUP_TOOLS.has(call.name)) return undefined;

      const evidence = await api.snapshot(EvidenceDoc, ctx);
      if (!evidence) return undefined;

      const dayKey = options.getDayKey();
      const dedupKey = buildToolDedupKey(dayKey, call.name, call.arguments);
      const cached = evidence.calls[dedupKey];
      if (!cached) return undefined;

      const idList = cached.evidenceIds.length > 0 ? cached.evidenceIds.join(", ") : "なし";
      return {
        block:
          `同一日内（${dayKey}）に同条件の ${call.name} を実行済みのため再取得を省略しました。` +
          `既出の Evidence ID を再利用してください。IDs: [${idList}] / 要約: ${cached.summary}`,
      };
    },
  });
}
