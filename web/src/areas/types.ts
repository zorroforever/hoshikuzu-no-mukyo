import type * as THREE from "three";
import type { Spot } from "../ui/types";

export interface Bounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** 通れない場所：円（x, z, r）か矩形。 */
export type Blocker = { x: number; z: number; r: number } | Bounds;

export interface ExitDef {
  /** つながる先のエリア id */
  to: string;
  /** area_graph.json の出口ノード名 */
  node: string;
  x: number;
  z: number;
  r: number;
}

export interface SpawnDef {
  x: number;
  z: number;
  /** 向き（Object3D.rotation.y。0 が +Z、π が -Z） */
  yaw: number;
}

export interface SpotDef {
  spot: Spot;
  x: number;
  z: number;
  r: number;
  /** 案内の文言（「E：」は場面側がつける） */
  label: string;
}

/** 1 つのエリア（箱庭）。 */
export interface AreaView {
  id: string;
  root: THREE.Group;
  groundY(x: number, z: number): number;
  bounds: Bounds;
  /** 歩ける範囲か（庭の門のような抜け道を含む）。 */
  inside(x: number, z: number): boolean;
  blockers: Blocker[];
  exits: ExitDef[];
  /** スポーン id（area_graph.json の *_arrive）→ 位置 */
  spawns: Record<string, SpawnDef>;
  spots: SpotDef[];
  /** 毎フレーム（t は経過秒、player は主人公の位置） */
  update(t: number, dt: number, player: THREE.Vector3): void;
}

export function walkable(a: AreaView, x: number, z: number, pad = 0.3): boolean {
  if (!a.inside(x, z)) return false;
  for (const b of a.blockers) {
    if ("r" in b) {
      if (Math.hypot(x - b.x, z - b.z) < b.r + pad) return false;
    } else if (x > b.minX - pad && x < b.maxX + pad && z > b.minZ - pad && z < b.maxZ + pad) return false;
  }
  return true;
}
