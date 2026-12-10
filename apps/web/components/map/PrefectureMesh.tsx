"use client";

import { Html } from "@react-three/drei";
import React from "react";
import * as THREE from "three";
import { BASE_EXTRUDE_DEPTH, HIGHLIGHT_EXTRUDE_DEPTH, HIGHLIGHT_SCALE_Z } from "@/lib/map";

interface PrefectureMeshProps {
  id: number;
  name: string;
  geometry: THREE.BufferGeometry;
  centroid: [number, number];
  highlighted: boolean;
  highlightColor?: string;
  candidateLabel?: string;
  onSelect?: (prefectureId: number, prefectureName: string) => void;
}

// 陸地の標準色（土台 #dce8ea より明るくしてジオラマの段差を出す）
const BASE_COLOR = "#f1f7f8";

// 非強調の都道府県で共有するマテリアル
const baseLandMaterial = new THREE.MeshStandardMaterial({
  color: BASE_COLOR,
  roughness: 0.6,
  metalness: 0.05,
});

// 強調色ごとのマテリアルキャッシュ（シャッフル時の再生成を防止）
const highlightLandMaterials = new Map<string, THREE.MeshStandardMaterial>();
function getHighlightLandMaterial(color: string): THREE.MeshStandardMaterial {
  let material = highlightLandMaterials.get(color);
  if (!material) {
    material = new THREE.MeshStandardMaterial({
      color,
      roughness: 0.6,
      metalness: 0.05,
    });
    highlightLandMaterials.set(color, material);
  }
  return material;
}

// ピン用のジオメトリ・マテリアルもモジュール単位で共有し、シャッフル時の破棄/再生成をゼロにする
const pinStemGeometry = new THREE.CylinderGeometry(0.02, 0.02, 0.2, 8);
const pinHeadGeometry = new THREE.SphereGeometry(0.06, 16, 16);
const pinStemMaterial = new THREE.MeshStandardMaterial({
  color: "#1a2530",
  roughness: 0.3,
});
const pinHeadMaterials = new Map<string, THREE.MeshStandardMaterial>();
function getPinHeadMaterial(color: string): THREE.MeshStandardMaterial {
  let material = pinHeadMaterials.get(color);
  if (!material) {
    material = new THREE.MeshStandardMaterial({
      color,
      roughness: 0.2,
      metalness: 0.1,
    });
    pinHeadMaterials.set(color, material);
  }
  return material;
}

const PrefectureMeshInner: React.FC<PrefectureMeshProps> = ({
  id,
  name,
  geometry,
  centroid,
  highlighted,
  highlightColor = "#ff6b6b",
  candidateLabel,
  onSelect,
}) => {
  // 候補地は少し高く・厚く押し出して目立たせる（再押し出しせず Z スケールで変更）
  const raisedY = highlighted ? 0.15 : 0;
  const depth = highlighted ? HIGHLIGHT_EXTRUDE_DEPTH : BASE_EXTRUDE_DEPTH;
  const scaleZ = highlighted ? HIGHLIGHT_SCALE_Z : 1;
  const material = highlighted ? getHighlightLandMaterial(highlightColor) : baseLandMaterial;

  // biome-ignore lint/suspicious/noExplicitAny: R3F pointer event type
  const handleClick = (e: any) => {
    e.stopPropagation();
    onSelect?.(id, name);
  };

  return (
    <group position={[0, raisedY, 0]}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: R3F groups are 3D meshes, not HTML interactive elements */}
      <group rotation={[-Math.PI / 2, 0, 0]} onClick={handleClick}>
        <mesh geometry={geometry} material={material} scale={[1, 1, scaleZ]} />

        {/* 候補地のピン・ラベル表示 */}
        {highlighted && (
          <group position={[centroid[0], centroid[1], depth + 0.1]}>
            {/* 3Dのピンの足（シリンダー）。デザインのインク色に合わせる */}
            <mesh
              rotation={[Math.PI / 2, 0, 0]}
              geometry={pinStemGeometry}
              material={pinStemMaterial}
            />
            {/* 3Dのピンの頭（スフィア） */}
            <mesh
              position={[0, 0, 0.1]}
              geometry={pinHeadGeometry}
              material={getPinHeadMaterial(highlightColor)}
            />

            {/* HTMLラベル */}
            <Html
              distanceFactor={8}
              position={[0, 0, 0.25]}
              center
              className="pointer-events-none select-none"
            >
              <div
                className="flex scale-90 flex-col items-center gap-0.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-bold text-white"
                style={{
                  backgroundColor: highlightColor,
                  // すりガラス調のソフト影をやめ、インク枠＋ぼかしゼロのハードシャドウへ
                  border: "2px solid #1a2530",
                  boxShadow: "2px 2px 0 0 #1a2530",
                  transform: "translateY(-10px)",
                }}
              >
                {candidateLabel && (
                  <span className="text-[10px] leading-none opacity-90">{candidateLabel}</span>
                )}
                <span className="leading-none">{name}</span>
              </div>
            </Html>
          </group>
        )}
      </group>
    </group>
  );
};

export const PrefectureMesh = React.memo(PrefectureMeshInner);
