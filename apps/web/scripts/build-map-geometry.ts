import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as d3 from "d3-geo";
import * as THREE from "three";
import * as topojson from "topojson-client";
import type { PrebakedPrefectureRecord } from "../lib/map";

// apps/web/lib/map.ts と同じ投影・押し出しパラメータ
const MAP_CENTER: [number, number] = [138.5, 36.5];
const MAP_SCALE = 15;
const BASE_EXTRUDE_DEPTH = 0.15;

// デフォルトカメラ位置 [0, 8, 9] でサブピクセル未満となる簡略化許容誤差（ワールド単位）
const SIMPLIFY_EPSILON = 0.006;

type Point2D = [number, number];
type Ring2D = Point2D[];

interface GeoJsonFeature {
  type: "Feature";
  properties: {
    id: number;
    nam_ja: string;
    nam?: string;
  };
  geometry:
    | { type: "Polygon"; coordinates: number[][][] }
    | { type: "MultiPolygon"; coordinates: number[][][][] };
}

interface GeoJsonFeatureCollection {
  type: "FeatureCollection";
  features: GeoJsonFeature[];
}

const projection = d3.geoMercator().center(MAP_CENTER).scale(MAP_SCALE).translate([0, 0]);

function perpendicularDistance(pt: Point2D, a: Point2D, b: Point2D): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    return Math.hypot(pt[0] - a[0], pt[1] - a[1]);
  }
  const t = ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / lenSq;
  const px = a[0] + t * dx;
  const py = a[1] + t * dy;
  return Math.hypot(pt[0] - px, pt[1] - py);
}

/**
 * Douglas-Peucker 法で投影済みリングを簡略化する。
 */
function simplifyRing(points: Ring2D, epsilon: number): Ring2D {
  if (points.length <= 2) {
    return points;
  }

  let maxDist = 0;
  let splitIdx = 0;
  const first = points[0];
  const last = points[points.length - 1];

  for (let i = 1; i < points.length - 1; i++) {
    const dist = perpendicularDistance(points[i], first, last);
    if (dist > maxDist) {
      maxDist = dist;
      splitIdx = i;
    }
  }

  if (maxDist > epsilon) {
    const left = simplifyRing(points.slice(0, splitIdx + 1), epsilon);
    const right = simplifyRing(points.slice(splitIdx), epsilon);
    return left.slice(0, -1).concat(right);
  }

  return [first, last];
}

function ringArea(ring: Ring2D): number {
  let area = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    area += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return Math.abs(area) * 0.5;
}

function projectRing(ring: number[][]): Ring2D {
  const projected: Ring2D = [];
  for (const pt of ring) {
    const p = projection([pt[0], pt[1]]);
    if (p) {
      // Three.js の座標系に合わせて Y 軸を反転
      projected.push([p[0], -p[1]]);
    }
  }
  return projected;
}

function buildPrefectureShapes(feature: GeoJsonFeature): THREE.Shape[] {
  const rawPolygons =
    feature.geometry.type === "Polygon"
      ? [feature.geometry.coordinates]
      : feature.geometry.coordinates;

  const projectedPolygons = rawPolygons.map((poly) => poly.map(projectRing));

  // 各都道府県の主要ポリゴン（最大面積）は必ず残す
  let primaryIdx = 0;
  let maxArea = -1;
  for (let i = 0; i < projectedPolygons.length; i++) {
    const ext = projectedPolygons[i][0];
    if (!ext) continue;
    const area = ringArea(ext);
    if (area > maxArea) {
      maxArea = area;
      primaryIdx = i;
    }
  }

  const shapes: THREE.Shape[] = [];

  for (let i = 0; i < projectedPolygons.length; i++) {
    const poly = projectedPolygons[i];
    const rawExterior = poly[0];
    if (!rawExterior || rawExterior.length < 3) continue;

    let exterior = simplifyRing(rawExterior, SIMPLIFY_EPSILON);
    if (exterior.length < 4) {
      if (i === primaryIdx) {
        exterior = rawExterior;
      } else {
        // サブピクセル未満の小島はスキップ
        continue;
      }
    }

    const shape = new THREE.Shape();
    shape.moveTo(exterior[0][0], exterior[0][1]);
    for (let j = 1; j < exterior.length; j++) {
      shape.lineTo(exterior[j][0], exterior[j][1]);
    }

    // 穴（インナーリング）
    for (let h = 1; h < poly.length; h++) {
      const rawHole = poly[h];
      if (!rawHole || rawHole.length < 4) continue;
      const hole = simplifyRing(rawHole, SIMPLIFY_EPSILON);
      if (hole.length < 4) continue;

      const holePath = new THREE.Path();
      holePath.moveTo(hole[0][0], hole[0][1]);
      for (let j = 1; j < hole.length; j++) {
        holePath.lineTo(hole[j][0], hole[j][1]);
      }
      shape.holes.push(holePath);
    }

    shapes.push(shape);
  }

  return shapes;
}

function main() {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const webRoot = path.resolve(scriptDir, "..");
  const inputPath = path.join(webRoot, "public", "japan.topojson");
  const outputPath = path.join(webRoot, "public", "japan-map.bin");

  const topoRaw = fs.readFileSync(inputPath, "utf8");
  const topoData = JSON.parse(topoRaw);

  if (!topoData?.objects?.japan) {
    throw new Error("Invalid TopoJSON structure: missing objects.japan");
  }

  const featureCollection = topojson.feature(
    topoData,
    topoData.objects.japan,
  ) as unknown as GeoJsonFeatureCollection;

  // 出力の決定性を保つため JIS 都道府県コード順（1〜47）にソート
  const features = [...featureCollection.features].sort(
    (a, b) => a.properties.id - b.properties.id,
  );

  const records: PrebakedPrefectureRecord[] = [];
  const payloadChunks: Buffer[] = [];
  let payloadByteOffset = 0;
  let totalVertices = 0;

  for (const feature of features) {
    const id = feature.properties.id;
    const name = feature.properties.nam_ja;

    const geoCentroid = d3.geoCentroid(feature as unknown as d3.GeoPermissibleObjects);
    const projectedCentroid = projection(geoCentroid);
    const centroid: [number, number] = projectedCentroid
      ? [projectedCentroid[0], -projectedCentroid[1]]
      : [0, 0];

    const shapes = buildPrefectureShapes(feature);
    if (shapes.length === 0) {
      throw new Error(`No shapes produced for prefecture ${id} (${name})`);
    }

    const geometry = new THREE.ExtrudeGeometry(shapes, {
      depth: BASE_EXTRUDE_DEPTH,
      bevelEnabled: false,
      steps: 1,
      curveSegments: 1,
    });

    const posAttr = geometry.getAttribute("position");
    const normAttr = geometry.getAttribute("normal");
    if (!posAttr || !normAttr) {
      geometry.dispose();
      throw new Error(`Missing position/normal attributes for prefecture ${id} (${name})`);
    }

    const posArray = new Float32Array(posAttr.array);
    const normArray = new Float32Array(normAttr.array);

    const posOffset = payloadByteOffset;
    const posBuf = Buffer.from(posArray.buffer, posArray.byteOffset, posArray.byteLength);
    payloadChunks.push(posBuf);
    payloadByteOffset += posBuf.byteLength;

    const normOffset = payloadByteOffset;
    const normBuf = Buffer.from(normArray.buffer, normArray.byteOffset, normArray.byteLength);
    payloadChunks.push(normBuf);
    payloadByteOffset += normBuf.byteLength;

    totalVertices += posAttr.count;

    records.push({
      id,
      name,
      centroid,
      posOffset,
      posCount: posArray.length,
      normOffset,
      normCount: normArray.length,
    });

    geometry.dispose();
  }

  const manifestBytes = Buffer.from(JSON.stringify(records), "utf8");
  const headerLengthBuf = Buffer.alloc(4);
  headerLengthBuf.writeUInt32LE(manifestBytes.byteLength, 0);

  // Float32Array の 4 バイトアラインメントを保証するためのパディング
  const unalignedPayloadStart = 4 + manifestBytes.byteLength;
  const paddingBytes = (4 - (unalignedPayloadStart % 4)) % 4;
  const paddingBuf = Buffer.alloc(paddingBytes);

  const finalBuffer = Buffer.concat([headerLengthBuf, manifestBytes, paddingBuf, ...payloadChunks]);
  fs.writeFileSync(outputPath, finalBuffer);

  console.log(
    `Generated ${path.relative(webRoot, outputPath)}: ${records.length} prefectures, ${totalVertices} vertices, ${(finalBuffer.byteLength / 1024).toFixed(1)} KB`,
  );
}

main();
