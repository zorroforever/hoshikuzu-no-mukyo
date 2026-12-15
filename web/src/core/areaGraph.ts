import areaGraphJson from "./data/area_graph.json";
import { isRecord, toNum } from "./text";

/** 辺：両端の出口ノード名・到着スポーン・画面外で移動にかかる秒数。 */
export interface Edge {
  a: string;
  b: string;
  seconds: number;
  /** エリア a にある、b へ出る出口のノード名。 */
  aExit: string;
  /** b から来た人が a で現れるスポーン id。 */
  aArrive: string;
  bExit: string;
  bArrive: string;
}

export type WanderRect = [minX: number, minZ: number, maxX: number, maxZ: number];

export interface AreaInfo {
  name: string;
  wander: WanderRect[];
}

/**
 * エリアグラフ（data/area_graph.json）。エリアをノード、出口を辺とする無向グラフ。
 * 経路は所要秒数の最短経路（ダイクストラ法）。
 */
export class AreaGraph {
  areas = new Map<string, AreaInfo>();
  edges: Edge[] = [];
  private adj = new Map<string, Map<string, Edge>>();

  constructor(data: unknown = areaGraphJson) {
    this.parse(data);
  }

  parse(data: unknown): void {
    this.areas = new Map();
    this.edges = [];
    this.adj = new Map();
    if (!isRecord(data)) return;
    if (isRecord(data.areas)) {
      for (const [id, v] of Object.entries(data.areas)) {
        const info = isRecord(v) ? v : {};
        const wander = Array.isArray(info.wander) ? (info.wander.filter((r) => Array.isArray(r) && r.length >= 4) as number[][]) : [];
        this.areas.set(id, { name: typeof info.name === "string" ? info.name : id, wander: wander.map((r) => [r[0]!, r[1]!, r[2]!, r[3]!]) });
        this.adj.set(id, new Map());
      }
    }
    if (Array.isArray(data.edges)) {
      for (const e of data.edges) {
        if (!isRecord(e)) continue;
        const a = String(e.a ?? "");
        const b = String(e.b ?? "");
        if (!this.areas.has(a) || !this.areas.has(b) || a === b) continue; // 不正な辺は捨てる
        const edge: Edge = {
          a,
          b,
          seconds: Math.max(toNum(e.seconds, 10), 0.1),
          aExit: String(e.a_exit ?? ""),
          aArrive: String(e.a_arrive ?? ""),
          bExit: String(e.b_exit ?? ""),
          bArrive: String(e.b_arrive ?? ""),
        };
        this.edges.push(edge);
        this.adj.get(a)!.set(b, edge);
        this.adj.get(b)!.set(a, edge);
      }
    }
  }

  hasArea(id: string): boolean {
    return this.areas.has(id);
  }
  areaIds(): string[] {
    return [...this.areas.keys()];
  }
  areaName(id: string): string {
    return this.areas.get(id)?.name ?? id;
  }
  neighbors(id: string): string[] {
    return [...(this.adj.get(id)?.keys() ?? [])];
  }
  hasEdge(a: string, b: string): boolean {
    return this.adj.get(a)?.has(b) ?? false;
  }
  edgeBetween(a: string, b: string): Edge | undefined {
    return this.adj.get(a)?.get(b);
  }
  /** 辺の所要秒数（辺が無ければ -1）。 */
  seconds(a: string, b: string): number {
    return this.edgeBetween(a, b)?.seconds ?? -1;
  }
  /** エリア from にある、to へ出る出口のノード名（辺が無ければ ""）。 */
  exitOf(from: string, to: string): string {
    const e = this.edgeBetween(from, to);
    if (!e) return "";
    return e.a === from ? e.aExit : e.bExit;
  }
  /** from から来た人が、エリア to で現れるスポーン id（辺が無ければ ""）。 */
  arriveSpawn(from: string, to: string): string {
    const e = this.edgeBetween(from, to);
    if (!e) return "";
    return e.a === to ? e.aArrive : e.bArrive;
  }
  wanderRects(id: string): WanderRect[] {
    return this.areas.get(id)?.wander ?? [];
  }

  /** 最短経路（始点と終点を含むエリア id の配列）。つながっていなければ空。 */
  shortestPath(from: string, to: string): string[] {
    if (!this.areas.has(from) || !this.areas.has(to)) return [];
    if (from === to) return [from];
    const dist = new Map<string, number>([[from, 0]]);
    const prev = new Map<string, string>();
    const todo: string[] = [from];
    const done = new Set<string>();
    while (todo.length > 0) {
      let best = 0;
      for (let i = 1; i < todo.length; i++) if (dist.get(todo[i]!)! < dist.get(todo[best]!)!) best = i;
      const cur = todo.splice(best, 1)[0]!;
      if (done.has(cur)) continue;
      done.add(cur);
      if (cur === to) break;
      for (const [nb, edge] of this.adj.get(cur)!) {
        const nd = dist.get(cur)! + edge.seconds;
        if (!dist.has(nb) || nd < dist.get(nb)! - 0.0001) {
          dist.set(nb, nd);
          prev.set(nb, cur);
          todo.push(nb);
        }
      }
    }
    if (!done.has(to)) return [];
    const out = [to];
    let p = to;
    while (p !== from) {
      p = prev.get(p)!;
      out.unshift(p);
    }
    return out;
  }

  /** 経路の合計秒数。 */
  pathSeconds(path: readonly string[]): number {
    let s = 0;
    for (let i = 0; i < path.length - 1; i++) s += this.seconds(path[i]!, path[i + 1]!);
    return s;
  }
}
