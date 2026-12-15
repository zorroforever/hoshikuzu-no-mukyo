export type InteractionKind = "ask" | "deliver" | string;

export interface Turn {
  id: string;
  kind: InteractionKind;
}

interface Pending extends Turn {
  seq: number;
}

/** 質問（ask：CLI が止まって待っている）は納品（deliver）より先。同じなら先に並んだ順。 */
export const PRIORITY: Record<string, number> = { ask: 2, deliver: 1 };

/**
 * NPC から話しかける会話の順番待ち（Godot の interaction_queue.gd）。会話は同時に1つだけ。
 * プレイヤーが別の会話やメニューの最中（canStart が false）なら、順番は誰にも渡さず待たせる。
 */
export class InteractionQueue {
  current: Turn | null = null;
  private pending: Pending[] = [];
  private seq = 0;

  priorityOf(kind: string): number {
    return PRIORITY[kind] ?? 0;
  }

  has(id: string): boolean {
    return this.indexOf(id) >= 0;
  }

  isBusy(): boolean {
    return this.current !== null;
  }

  currentId(): string {
    return this.current?.id ?? "";
  }

  /** 順番待ちに並ぶ。すでに並んでいれば種類だけ更新する（並んだ順は保つ）。今の順番の人は並べない。 */
  request(id: string, kind: InteractionKind): boolean {
    if (id === "" || this.currentId() === id) return false;
    const i = this.indexOf(id);
    if (i >= 0) {
      this.pending[i]!.kind = kind;
      return true;
    }
    this.seq += 1;
    this.pending.push({ id, kind, seq: this.seq });
    return true;
  }

  cancel(id: string): void {
    const i = this.indexOf(id);
    if (i >= 0) this.pending.splice(i, 1);
    if (this.currentId() === id) this.current = null;
  }

  /** 順番を渡す相手の並び（優先度が高い順、同じなら並んだ順）。 */
  pendingIds(): string[] {
    return [...this.pending]
      .sort((x, y) => {
        const px = this.priorityOf(x.kind);
        const py = this.priorityOf(y.kind);
        return px !== py ? py - px : x.seq - y.seq;
      })
      .map((e) => e.id);
  }

  /**
   * 順番を1人に渡す。canStart が false か、すでに誰かが会話中なら何も渡さない（null）。
   * eligible が false の人は飛ばす（近くにいない人など）。
   */
  grant(canStart: boolean, eligible?: (id: string) => boolean): Turn | null {
    if (!canStart || this.isBusy()) return null;
    for (const id of this.pendingIds()) {
      if (eligible && !eligible(id)) continue;
      const i = this.indexOf(id);
      const p = this.pending[i]!;
      this.current = { id, kind: p.kind };
      this.pending.splice(i, 1);
      return this.current;
    }
    return null;
  }

  /** 会話が終わった。 */
  release(id: string): void {
    if (this.currentId() === id) this.current = null;
  }

  clear(): void {
    this.current = null;
    this.pending = [];
  }

  private indexOf(id: string): number {
    return this.pending.findIndex((e) => e.id === id);
  }
}
