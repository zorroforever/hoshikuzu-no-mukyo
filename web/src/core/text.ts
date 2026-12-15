/** 文字数は Godot と同じくコードポイントで数える。 */
export function strlen(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

export function left(s: string, n: number): string {
  const a = Array.from(s);
  return a.length <= n ? s : a.slice(0, Math.max(n, 0)).join("");
}

const SPACES = new Set([0x20, 0x09, 0x0a, 0x0d, 0x3000, 0xa0]);

/** 前後の空白・改行（全角スペースを含む）を削る。 */
export function stripEdges(s: string): string {
  const a = Array.from(s);
  let start = 0;
  let end = a.length;
  while (start < end && SPACES.has(a[start]!.codePointAt(0)!)) start++;
  while (end > start && SPACES.has(a[end - 1]!.codePointAt(0)!)) end--;
  return a.slice(start, end).join("");
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function toInt(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : fallback;
}

export function toNum(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}
