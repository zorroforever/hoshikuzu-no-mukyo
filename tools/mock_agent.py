#!/usr/bin/env python3
"""星屑夢境のモックエージェント。docs/agent-protocol.md のプロトコルを stdio で話す。

stdout: 1行1JSON（started / progress / say / result）
stdin : 1行1JSON（interrupt / cancel）

標準ライブラリのみ使用。実際の AI CLI は呼ばない。

使い方:
  python3 tools/mock_agent.py --task-id t1 [--agent mock] [--params JSON | --params-b64 BASE64] [--fast]
                              [--step-seconds S] [--fail] [--exit-without-result]
                              [--emit-garbage]
"""
import argparse
import base64
import json
import queue
import sys
import threading
import time

DEFAULT_STEPS = [
    {"name": "リポジトリを読む", "say": "まずはリポジトリを読んでみるね。どこに何があるかな…"},
    {"name": "計画を立てる", "say": "よし、手順が見えてきた。計画を立てよう。"},
    {"name": "実装", "say": "カタカタ…いま実装してるところ！"},
    {"name": "テスト", "say": "テストを回してみる。緑になりますように…"},
]


def log(msg):
    """診断はすべて stderr へ。stdout はプロトコル専用。"""
    try:
        sys.stderr.write("[mock_agent] %s\n" % msg)
        sys.stderr.flush()
    except Exception:
        pass


class Agent:
    def __init__(self, args):
        self.task_id = args.task_id
        self.agent = args.agent
        self.fail = args.fail
        self.exit_without_result = args.exit_without_result
        self.emit_garbage = args.emit_garbage
        params = {}
        raw_params = args.params
        if args.params_b64:
            try:
                raw_params = base64.b64decode(args.params_b64).decode("utf-8")
            except (ValueError, UnicodeDecodeError):
                log("--params-b64 を読めないので無視します")
                raw_params = ""
        if raw_params:
            try:
                params = json.loads(raw_params)
                if not isinstance(params, dict):
                    params = {}
            except ValueError:
                log("--params が JSON ではないので無視します")
        self.title = str(params.get("title", "おしごと"))
        self.fail = self.fail or bool(params.get("fail", False))
        steps = params.get("steps")
        self.steps = []
        if isinstance(steps, list):
            for s in steps:
                if isinstance(s, dict) and s.get("name"):
                    self.steps.append({"name": str(s["name"]), "say": str(s.get("say", ""))})
                elif isinstance(s, str) and s:
                    self.steps.append({"name": s, "say": ""})
        if not self.steps:
            self.steps = list(DEFAULT_STEPS)
        if args.step_seconds is not None and args.step_seconds > 0:
            self.step_seconds = args.step_seconds
        elif args.fast:
            self.step_seconds = 0.25
        else:
            self.step_seconds = float(params.get("step_seconds", 3.5))
        self.tick = min(0.5, max(0.05, self.step_seconds / 5.0))
        self.inbox = queue.Queue()
        self.current_step = ""
        self.cancelled = False

    # ------------------------------------------------------------ 出力
    def emit(self, obj):
        obj.setdefault("task_id", self.task_id)
        line = json.dumps(obj, ensure_ascii=False)
        try:
            sys.stdout.write(line + "\n")
            sys.stdout.flush()
        except (BrokenPipeError, ValueError):
            # ゲーム側が先に閉じた
            raise SystemExit(0)

    def raw(self, text):
        try:
            sys.stdout.write(text + "\n")
            sys.stdout.flush()
        except (BrokenPipeError, ValueError):
            raise SystemExit(0)

    # ------------------------------------------------------------ 入力
    def reader(self):
        try:
            for line in sys.stdin:
                line = line.strip()
                if not line:
                    continue
                try:
                    msg = json.loads(line)
                except ValueError:
                    log("壊れた行を無視: %r" % line[:200])
                    continue
                if not isinstance(msg, dict):
                    log("オブジェクトでない行を無視: %r" % line[:200])
                    continue
                self.inbox.put(msg)
        except Exception as e:  # noqa: BLE001
            log("stdin 読み取り終了: %s" % e)
        self.inbox.put({"type": "_eof"})

    def handle_inbox(self):
        while True:
            try:
                msg = self.inbox.get_nowait()
            except queue.Empty:
                return
            mtype = msg.get("type")
            if msg.get("task_id") not in (None, self.task_id):
                log("別タスク宛てのメッセージを無視: %r" % msg)
                continue
            if mtype == "interrupt":
                text = str(msg.get("text", "")).strip()
                if text:
                    self.emit({"type": "say", "text": self.reply_to(text)})
            elif mtype == "cancel":
                log("cancel を受信しました")
                self.cancelled = True
            elif mtype == "_eof":
                # ゲームが stdin を閉じても作業は続ける（stdout が閉じたら終わる）
                pass
            else:
                log("知らない type を無視: %r" % mtype)

    def reply_to(self, text):
        step = self.current_step or "準備"
        return "「%s」だね、了解！いまは『%s』の途中だから、そこに反映するよ。" % (text, step)

    # ------------------------------------------------------------ 本体
    def run(self):
        threading.Thread(target=self.reader, daemon=True).start()
        self.emit({"type": "started", "agent": self.agent})
        if self.emit_garbage:
            # 壊れた行・知らない type・型違いを混ぜる（ゲーム側の耐性テスト用）
            self.raw("this is not json {")
            self.raw("[1, 2, 3]")
            self.raw('{"no_type": true}')
            self.emit({"type": "telemetry", "cpu": 12})
            self.emit({"type": "progress", "pct": "たくさん", "step": 5})
            self.raw('{"type": "say", "text": "途中で切れた')
        total = len(self.steps)
        for i, step in enumerate(self.steps):
            self.current_step = step["name"]
            if step["say"]:
                self.emit({"type": "say", "text": step["say"]})
            start = time.monotonic()
            while True:
                self.handle_inbox()
                if self.cancelled:
                    log("キャンセルされたので終了します")
                    return 0
                elapsed = time.monotonic() - start
                frac = min(1.0, elapsed / self.step_seconds)
                pct = int(round((i + frac) / total * 100))
                self.emit({"type": "progress", "pct": min(pct, 99), "step": step["name"]})
                if frac >= 1.0:
                    break
                time.sleep(self.tick)
        self.handle_inbox()
        if self.cancelled:
            return 0
        if self.exit_without_result:
            log("result を出さずに終了します（テスト用）")
            return 3
        self.emit({"type": "progress", "pct": 100, "step": "完了"})
        if self.fail:
            self.emit({"type": "result", "status": "failure", "summary": "「%s」はうまくいかなかった…" % self.title})
        else:
            self.emit({"type": "result", "status": "success", "summary": "「%s」が終わったよ！" % self.title})
        return 0


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--task-id", default="local-task")
    p.add_argument("--agent", default="mock_agent")
    p.add_argument("--params", default="")
    p.add_argument("--params-b64", default="", help="--params の JSON を UTF-8 の base64 にしたもの（Windows で引用符が失われるのを避ける）")
    p.add_argument("--fast", action="store_true", help="テスト用に短時間で終える")
    p.add_argument("--step-seconds", type=float, default=None)
    p.add_argument("--fail", action="store_true", help="failure の result を返す")
    p.add_argument("--exit-without-result", action="store_true", help="result を出さずに終了する")
    p.add_argument("--emit-garbage", action="store_true", help="壊れた行を混ぜて出す")
    args = p.parse_args(argv)
    for stream in (sys.stdout, sys.stdin, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except Exception:  # noqa: BLE001
            pass
    return Agent(args).run()


if __name__ == "__main__":
    sys.exit(main())
