/** 差し込める乱数（mulberry32）。seed を与えるとテストで決定的に動く。 */
export class Rng {
  private s: number;

  constructor(seed?: number) {
    this.s = (seed ?? Math.floor(Math.random() * 0x100000000)) >>> 0;
  }

  seed(value: number): void {
    this.s = value >>> 0;
  }

  /** [0, 1) */
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** [min, max) */
  range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }

  /** 0 以上 n 未満の整数 */
  int(n: number): number {
    return Math.floor(this.next() * Math.max(n, 1));
  }
}
