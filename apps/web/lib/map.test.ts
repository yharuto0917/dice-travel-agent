import fs from "node:fs";
import path from "node:path";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  BASE_EXTRUDE_DEPTH,
  HIGHLIGHT_EXTRUDE_DEPTH,
  HIGHLIGHT_SCALE_Z,
  parsePrebakedMapBinary,
} from "./map";
import { PREFECTURES } from "./prefectures";

function loadPrebakedBinary(): ArrayBuffer {
  const binPath = path.resolve(import.meta.dirname, "../public/japan-map.bin");
  const buf = fs.readFileSync(binPath);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

describe("parsePrebakedMapBinary", () => {
  it("全47都道府県を PREFECTURES と一致する id・name で返す", () => {
    const prefectures = parsePrebakedMapBinary(loadPrebakedBinary());
    try {
      expect(prefectures).toHaveLength(47);

      const expectedById = new Map(PREFECTURES.map((p) => [p.id, p.name]));
      const seenIds = new Set<number>();

      for (const pref of prefectures) {
        expect(seenIds.has(pref.id)).toBe(false);
        seenIds.add(pref.id);
        expect(expectedById.get(pref.id)).toBe(pref.name);
      }

      expect(seenIds.size).toBe(47);
    } finally {
      for (const pref of prefectures) {
        pref.geometry.dispose();
      }
    }
  });

  it("各都道府県の position・normal 属性、Z方向の厚み 0.15、有限な重心を満たす", () => {
    const prefectures = parsePrebakedMapBinary(loadPrebakedBinary());
    try {
      for (const pref of prefectures) {
        const pos = pref.geometry.getAttribute("position");
        const norm = pref.geometry.getAttribute("normal");

        expect(pos).toBeDefined();
        expect(norm).toBeDefined();
        expect(pos.count).toBeGreaterThan(0);
        expect(norm.count).toBe(pos.count);

        for (let i = 0; i < pos.array.length; i++) {
          expect(Number.isFinite(pos.array[i])).toBe(true);
        }
        for (let i = 0; i < norm.array.length; i++) {
          expect(Number.isFinite(norm.array[i])).toBe(true);
        }

        pref.geometry.computeBoundingBox();
        const box = pref.geometry.boundingBox;
        expect(box).not.toBeNull();
        expect(box?.min.z).toBeCloseTo(0, 5);
        expect(box?.max.z).toBeCloseTo(BASE_EXTRUDE_DEPTH, 5);

        expect(pref.centroid).toHaveLength(2);
        expect(Number.isFinite(pref.centroid[0])).toBe(true);
        expect(Number.isFinite(pref.centroid[1])).toBe(true);
      }
    } finally {
      for (const pref of prefectures) {
        pref.geometry.dispose();
      }
    }
  });

  it("Z軸の強調スケール 0.25 / 0.15 は z=0 を維持し z=0.15 を 0.25 へ変換し法線方向を保つ", () => {
    expect(HIGHLIGHT_SCALE_Z).toBeCloseTo(HIGHLIGHT_EXTRUDE_DEPTH / BASE_EXTRUDE_DEPTH, 6);

    const scaleMatrix = new THREE.Matrix4().makeScale(1, 1, HIGHLIGHT_SCALE_Z);
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(scaleMatrix);

    const bottomPoint = new THREE.Vector3(1.2, -0.5, 0).applyMatrix4(scaleMatrix);
    const topPoint = new THREE.Vector3(1.2, -0.5, BASE_EXTRUDE_DEPTH).applyMatrix4(scaleMatrix);
    expect(bottomPoint.z).toBeCloseTo(0, 6);
    expect(topPoint.z).toBeCloseTo(HIGHLIGHT_EXTRUDE_DEPTH, 6);

    // 上下面の法線 (0, 0, ±1) と側面の法線 (nx, ny, 0) は正規化後に方向が不変
    const topNormal = new THREE.Vector3(0, 0, 1).applyMatrix3(normalMatrix).normalize();
    const bottomNormal = new THREE.Vector3(0, 0, -1).applyMatrix3(normalMatrix).normalize();
    const sideNormal = new THREE.Vector3(0.6, 0.8, 0).applyMatrix3(normalMatrix).normalize();

    expect(topNormal.x).toBeCloseTo(0, 6);
    expect(topNormal.y).toBeCloseTo(0, 6);
    expect(topNormal.z).toBeCloseTo(1, 6);

    expect(bottomNormal.x).toBeCloseTo(0, 6);
    expect(bottomNormal.y).toBeCloseTo(0, 6);
    expect(bottomNormal.z).toBeCloseTo(-1, 6);

    expect(sideNormal.x).toBeCloseTo(0.6, 6);
    expect(sideNormal.y).toBeCloseTo(0.8, 6);
    expect(sideNormal.z).toBeCloseTo(0, 6);
  });

  it("不正または破損したバイナリバッファに対してエラーを送出する", () => {
    expect(() => parsePrebakedMapBinary(new ArrayBuffer(2))).toThrow();

    const badHeader = new ArrayBuffer(16);
    new DataView(badHeader).setUint32(0, 9999, true);
    expect(() => parsePrebakedMapBinary(badHeader)).toThrow();
  });
});
