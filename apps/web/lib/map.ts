import * as THREE from "three";

/** 地図上に表示する行き先候補（ピン・ラベルの描画に使うビューモデル）。 */
export interface MapCandidate {
  /** JIS都道府県コード（1〜47）。topojson の properties.id と一致。 */
  prefectureId: number;
  prefectureName: string;
  /** ピン・ラベルの色 */
  color: string;
  /** 「候補 1」などの表示ラベル */
  label: string;
}

/** ビルド時に生成される japan-map.bin のマニフェストレコード。 */
export interface PrebakedPrefectureRecord {
  id: number;
  name: string;
  centroid: [number, number];
  /** Float32 ペイロード先頭からのバイトオフセット（4バイト境界） */
  posOffset: number;
  /** Float32 要素数（頂点数 * 3） */
  posCount: number;
  /** Float32 ペイロード先頭からのバイトオフセット（4バイト境界） */
  normOffset: number;
  /** Float32 要素数（頂点数 * 3） */
  normCount: number;
}

/** ランタイムで描画に使う事前ベイク済み都道府県ジオメトリ。 */
export interface PrebakedPrefectureGeometry {
  id: number;
  name: string;
  centroid: [number, number];
  geometry: THREE.BufferGeometry;
}

// 日本の中心付近の座標
export const MAP_CENTER: [number, number] = [138.5, 36.5];
// Three.js空間での地図の大きさに合わせたスケール調整
export const MAP_SCALE = 15;

// 通常時・強調時の押し出し厚み（Z軸スケールで強調表示を切り替える）
export const BASE_EXTRUDE_DEPTH = 0.15;
export const HIGHLIGHT_EXTRUDE_DEPTH = 0.25;
export const HIGHLIGHT_SCALE_Z = HIGHLIGHT_EXTRUDE_DEPTH / BASE_EXTRUDE_DEPTH;

/**
 * ビルド時に生成された japan-map.bin をゼロコピーの Float32Array ビューで読み込み、
 * 47都道府県ぶんの THREE.BufferGeometry を構築します。
 */
export function parsePrebakedMapBinary(buffer: ArrayBuffer): PrebakedPrefectureGeometry[] {
  if (buffer.byteLength < 4) {
    throw new Error("Invalid prebaked map binary: buffer too small for header");
  }

  const view = new DataView(buffer);
  const headerLength = view.getUint32(0, true);
  if (headerLength === 0 || 4 + headerLength > buffer.byteLength) {
    throw new Error("Invalid prebaked map binary: invalid header length");
  }

  const manifestBytes = new Uint8Array(buffer, 4, headerLength);
  const manifestJson = new TextDecoder("utf-8").decode(manifestBytes);
  const records = JSON.parse(manifestJson) as PrebakedPrefectureRecord[];

  if (!Array.isArray(records)) {
    throw new Error("Invalid prebaked map binary: manifest is not an array");
  }

  const payloadStart = Math.ceil((4 + headerLength) / 4) * 4;
  const result: PrebakedPrefectureGeometry[] = [];

  for (const record of records) {
    const posByteStart = payloadStart + record.posOffset;
    const posByteEnd = posByteStart + record.posCount * Float32Array.BYTES_PER_ELEMENT;
    const normByteStart = payloadStart + record.normOffset;
    const normByteEnd = normByteStart + record.normCount * Float32Array.BYTES_PER_ELEMENT;

    if (
      posByteStart % 4 !== 0 ||
      normByteStart % 4 !== 0 ||
      posByteEnd > buffer.byteLength ||
      normByteEnd > buffer.byteLength
    ) {
      for (const item of result) {
        item.geometry.dispose();
      }
      throw new Error(`Invalid prebaked map binary: buffer out of bounds for id=${record.id}`);
    }

    const positions = new Float32Array(buffer, posByteStart, record.posCount);
    const normals = new Float32Array(buffer, normByteStart, record.normCount);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    geometry.computeBoundingSphere();

    result.push({
      id: record.id,
      name: record.name,
      centroid: record.centroid,
      geometry,
    });
  }

  return result;
}
