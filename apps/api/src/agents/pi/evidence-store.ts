import type { JsonValue } from "@earendil-works/chord/json";
import { defineDoc, type JsonObject } from "@earendil-works/pi-durable";
import type {
  GeoPoint,
  ImageResult,
  Lodging,
  PlanItem,
  Poi,
  Restaurant,
  TransportLeg,
  WeatherDaily,
} from "@repo/shared";

/** Evidence Store が扱うドメイン種別。 */
export type EvidenceKind =
  | "poi"
  | "hotel"
  | "rest"
  | "transit"
  | "weather"
  | "img"
  | "geo"
  | "calc";

/** Evidence Store に格納する 1 件の証拠エントリ（生データはここだけに保持する）。 */
export interface EvidenceEntry extends JsonObject {
  readonly id: string;
  readonly kind: EvidenceKind;
  readonly label: string;
  readonly summary: string;
  readonly raw: JsonValue;
  readonly dayKey: string;
  readonly recordedAt: number;
}

/** 同一日内重複呼び出し検出用のキャッシュエントリ。 */
export interface EvidenceCallCacheEntry extends JsonObject {
  readonly tool: string;
  readonly dayKey: string;
  readonly fingerprint: string;
  readonly summary: string;
  readonly evidenceIds: string[];
  readonly recordedAt: number;
}

/** 統合 DO 内の全セッション（計画生成・チャット）で共有する Evidence Store ドキュメント状態。 */
export interface EvidenceDocState extends JsonObject {
  items: Record<string, EvidenceEntry>;
  calls: Record<string, EvidenceCallCacheEntry>;
}

/**
 * 共有 Evidence Store ドキュメント（`scope: "session"`, #119）。
 * 計画生成セッションとチャットセッションが同一 DO 内で原子的に読み書き・共有する。
 */
export const EvidenceDoc = defineDoc<EvidenceDocState>({
  kind: "tabidice.evidence",
  version: 1,
  scope: "session",
  initial: () => ({
    items: {},
    calls: {},
  }),
  checkpointWhen: (_value, ops) => ops.length >= 20,
});

/** 文字列から決定的な 4 桁 16 進短縮ハッシュ（FNV-1a 32bit 下位 16bit）を生成する。 */
export function shortHashHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0").slice(0, 4);
}

/**
 * Evidence ID を払い出す（例: `poi:3f2a`, `rest:8b1c`, `hotel:1d4e`）。
 * 同一キーの重複衝突時は連番サフィックスを付けて一意性を保証する。
 */
export function allocateEvidenceId(
  kind: EvidenceKind,
  seed: string,
  existingItems: Readonly<Record<string, EvidenceEntry>>,
): string {
  const base = `${kind}:${shortHashHex(`${kind}:${seed}`)}`;
  const existing = existingItems[base];
  if (!existing || existing.label === seed) {
    return base;
  }
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}-${i}`;
    if (!existingItems[candidate]) return candidate;
  }
  return `${base}-${crypto.randomUUID().slice(0, 4)}`;
}

/** Evidence ID から生エントリを引く。未登録なら undefined。 */
export function getEvidenceById(
  state: Readonly<EvidenceDocState> | undefined,
  id: string,
): EvidenceEntry | undefined {
  if (!state) return undefined;
  return state.items[id];
}

/** 旅程アイテムの Evidence ID 解決結果。 */
export interface EvidenceResolutionResult {
  readonly items: PlanItem[];
  readonly resolvedIds: string[];
  readonly unresolvedIds: string[];
}

/**
 * モデルが出力した旅程アイテム群の `evidenceId` を Evidence Store の生データから解決し、
 * 座標（`location.point`）・住所（`location.address`）・公式 URL（`sourceUrl`）・画像（`image`）を復元する。
 * Evidence Store に存在しない `evidenceId` は `unresolvedIds` として検出し、ハルシネーションを防ぐ。
 */
export function resolvePlanItemsFromEvidence(
  items: readonly PlanItem[],
  state: Readonly<EvidenceDocState> | undefined,
): EvidenceResolutionResult {
  const resolvedIds: string[] = [];
  const unresolvedIds: string[] = [];

  const resolvedItems = items.map((item) => {
    const refId = item.evidenceId?.trim();
    if (!refId) return item;

    const entry = getEvidenceById(state, refId);
    if (!entry) {
      unresolvedIds.push(refId);
      return item;
    }

    resolvedIds.push(refId);
    return hydrateItemFromEvidence(item, entry);
  });

  return {
    items: resolvedItems,
    resolvedIds,
    unresolvedIds,
  };
}

function hydrateItemFromEvidence(item: PlanItem, entry: EvidenceEntry): PlanItem {
  const raw = entry.raw as Record<string, unknown> | null;
  if (!raw || typeof raw !== "object") return item;

  if (entry.kind === "poi") {
    const poi = raw as unknown as Poi;
    return {
      ...item,
      location: {
        name: item.location?.name || poi.name,
        address: item.location?.address ?? poi.address,
        point: item.location?.point ?? poi.point,
      },
      sourceUrl: item.sourceUrl ?? poi.url,
      image: item.image ?? poi.image,
    };
  }

  if (entry.kind === "hotel") {
    const hotel = raw as unknown as Lodging;
    return {
      ...item,
      location: {
        name: item.location?.name || hotel.name,
        address: item.location?.address,
        point: item.location?.point ?? hotel.point,
      },
      cost: item.cost ?? hotel.pricePerNight,
      sourceUrl: item.sourceUrl ?? hotel.url,
      image: item.image ?? hotel.image,
    };
  }

  if (entry.kind === "rest") {
    const rest = raw as unknown as Restaurant;
    return {
      ...item,
      location: {
        name: item.location?.name || rest.name,
        address: item.location?.address,
        point: item.location?.point ?? rest.point,
      },
      cost: item.cost ?? rest.budget,
      sourceUrl: item.sourceUrl ?? rest.url,
      image: item.image ?? rest.image,
    };
  }

  if (entry.kind === "img") {
    const img = raw as unknown as ImageResult;
    return {
      ...item,
      image: item.image ?? { url: img.url, thumbUrl: img.thumbUrl, alt: img.alt, generated: false },
      attribution:
        item.attribution ??
        (img.author ? { author: img.author, url: img.authorUrl, source: img.source } : undefined),
    };
  }

  if (entry.kind === "geo") {
    const point = (raw as { point?: GeoPoint }).point;
    if (!point) return item;
    return {
      ...item,
      location: {
        name: item.location?.name || entry.label,
        address: item.location?.address,
        point: item.location?.point ?? point,
      },
    };
  }

  if (entry.kind === "transit") {
    const leg = raw as unknown as TransportLeg;
    return {
      ...item,
      durationMin: item.durationMin ?? leg.durationMin,
      cost: item.cost ?? leg.cost,
    };
  }

  if (entry.kind === "weather") {
    // 天気は説明補助のみ（アイテム構造は変更しない）
    const _weather = raw as unknown as WeatherDaily;
    void _weather;
    return item;
  }

  return item;
}
