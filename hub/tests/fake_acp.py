"""テスト用の偽 ACP エージェント（JSON-RPC 2.0 over stdio、標準ライブラリのみ）。

プロンプトの中の印で動作を変える:
  [perm]      session/request_permission を送り、答えが来るまで止まる（FAKE_ACP_WAITING に印を書く）
  [question]  最後のメッセージに QUESTION: / CHOICES: を付ける
  [write]     cwd に hello.txt を書き、tool_call を流す
  [usage]     応答に usage を付ける
  [fs]        クライアントへ fs/read_text_file を要求し、返ってきたエラーコードを報告する
  [hang]      応答しない（session/cancel で stopReason=cancelled を返す）
  [die]       途中で終了コード 3 で落ちる
  [refuse]    stopReason=refusal
環境変数:
  FAKE_ACP_LOG       受け取ったメッセージを1行ずつ JSONL で書く
  FAKE_ACP_LOAD      1 なら loadSession を名乗る（セッションは FAKE_ACP_STATE に残す）
  FAKE_ACP_CLOSE     1 なら session/close を名乗る
  FAKE_ACP_STATE     セッションを残すファイル（session/load 用）
  FAKE_ACP_WAITING   [perm] で止まっているあいだ作るファイル
  FAKE_ACP_NEW_ERROR session/new をこのエラーメッセージで失敗させる（認証が要る状態の模擬）
"""
import json
import os
import queue
import sys
import threading
import time

for s in (sys.stdin, sys.stdout):
    s.reconfigure(encoding="utf-8")

LOG = os.environ.get("FAKE_ACP_LOG")
STATE = os.environ.get("FAKE_ACP_STATE")
inbox = queue.Queue()
send_lock = threading.Lock()


def out(obj):
    with send_lock:
        sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
        sys.stdout.flush()


def log(obj):
    if LOG:
        with open(LOG, "a", encoding="utf-8") as f:
            f.write(json.dumps(obj, ensure_ascii=False) + "\n")


def reader():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            inbox.put(json.loads(line))
        except ValueError:
            pass
    inbox.put(None)


def update(sid, upd):
    out({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": sid, "update": upd}})


def chunk(sid, text):
    update(sid, {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text}})


def load_state():
    if STATE and os.path.exists(STATE):
        with open(STATE, encoding="utf-8") as f:
            return json.load(f)
    return {}


def save_state(st):
    if STATE:
        with open(STATE, "w", encoding="utf-8") as f:
            json.dump(st, f)


def wait_response(rid, sid):
    """リクエスト rid への応答を待つ（そのあいだ session/cancel は見る）。"""
    while True:
        m = inbox.get()
        if m is None:
            sys.exit(0)
        log(m)
        if m.get("id") == rid and "method" not in m:
            return m
        if m.get("method") == "session/cancel":
            return {"cancelled": True}


counter = [0]
cancelled = [False]


def handle_prompt(rid, params):
    sid = params["sessionId"]
    text = "".join(b.get("text", "") for b in params.get("prompt", []) if b.get("type") == "text")
    cancelled[0] = False
    cwd = load_state().get("cwd", {}).get(sid, os.getcwd())
    notes = []
    chunk(sid, "取りかかります。")
    if "[die]" in text:
        os._exit(3)
    if "[hang]" in text:
        while True:
            m = inbox.get()
            if m is None:
                sys.exit(0)
            log(m)
            if m.get("method") == "session/cancel":
                out({"jsonrpc": "2.0", "id": rid, "result": {"stopReason": "cancelled"}})
                return
    if "[write]" in text:
        path = os.path.join(cwd, "hello.txt")
        update(sid, {"sessionUpdate": "tool_call", "toolCallId": "tc-w", "title": "Write " + path.replace("\\", "/"),
                     "kind": "edit", "status": "in_progress"})
        with open(path, "w", encoding="utf-8") as f:
            f.write("こんにちは\n")
        update(sid, {"sessionUpdate": "tool_call_update", "toolCallId": "tc-w", "status": "completed"})
        chunk(sid, "ファイルを書きました。")
    if "[fs]" in text:
        counter[0] += 1
        rid2 = f"fs{counter[0]}"
        out({"jsonrpc": "2.0", "id": rid2, "method": "fs/read_text_file",
             "params": {"sessionId": sid, "path": os.path.join(cwd, "README.md")}})
        r = wait_response(rid2, sid)
        notes.append("fs error=%s" % (r.get("error") or {}).get("code"))
    if "[perm]" in text:
        counter[0] += 1
        rid2 = f"perm{counter[0]}"
        update(sid, {"sessionUpdate": "tool_call", "toolCallId": "tc-p", "title": "npm install を実行", "kind": "execute",
                     "status": "pending", "rawInput": {"command": "npm install"}})
        out({"jsonrpc": "2.0", "id": rid2, "method": "session/request_permission",
             "params": {"sessionId": sid,
                        "toolCall": {"toolCallId": "tc-p", "title": "npm install を実行してもよいですか？",
                                     "kind": "execute", "rawInput": {"command": "npm install"}},
                        "options": [{"optionId": "allow-once", "name": "今回だけ許可", "kind": "allow_once"},
                                    {"optionId": "reject-once", "name": "拒否", "kind": "reject_once"}]}})
        waiting = os.environ.get("FAKE_ACP_WAITING")
        if waiting:
            open(waiting, "w").close()
        r = wait_response(rid2, sid)
        if waiting and os.path.exists(waiting):
            os.remove(waiting)
        if r.get("cancelled"):
            out({"jsonrpc": "2.0", "id": rid, "result": {"stopReason": "cancelled"}})
            return
        outcome = (r.get("result") or {}).get("outcome") or {}
        notes.append("permission=%s:%s" % (outcome.get("outcome"), outcome.get("optionId")))
        update(sid, {"sessionUpdate": "tool_call_update", "toolCallId": "tc-p", "status": "completed"})
    final = "完了: " + text.strip().splitlines()[0][:60]
    if notes:
        final += " (" + ", ".join(notes) + ")"
    if "[question]" in text:
        final += "\nQUESTION: どちらの設計にしますか？\nCHOICES: 小さく作る | 丁寧に作る"
    chunk(sid, "\n" + final)
    res = {"stopReason": "refusal" if "[refuse]" in text else "end_turn"}
    if "[usage]" in text:
        res["usage"] = {"totalTokens": 1700, "inputTokens": 1000, "outputTokens": 500, "cachedReadTokens": 150,
                        "cachedWriteTokens": 50}
    out({"jsonrpc": "2.0", "id": rid, "result": res})


def main():
    threading.Thread(target=reader, daemon=True).start()
    log({"argv": sys.argv[1:], "cwd": os.getcwd()})
    can_load = os.environ.get("FAKE_ACP_LOAD") == "1"
    while True:
        m = inbox.get()
        if m is None:
            return
        log(m)
        method, rid = m.get("method"), m.get("id")
        params = m.get("params") or {}
        if method == "initialize":
            caps = {"loadSession": can_load, "promptCapabilities": {"image": False, "audio": False,
                                                                     "embeddedContext": False}}
            if os.environ.get("FAKE_ACP_CLOSE") == "1":
                caps["sessionCapabilities"] = {"close": {}}
            out({"jsonrpc": "2.0", "id": rid, "result": {
                "protocolVersion": 1, "agentInfo": {"name": "fake-acp", "version": "0.0.1"}, "authMethods": [],
                "agentCapabilities": caps}})
        elif method == "session/new":
            if os.environ.get("FAKE_ACP_NEW_ERROR"):
                out({"jsonrpc": "2.0", "id": rid, "error": {"code": -32000, "message": os.environ["FAKE_ACP_NEW_ERROR"],
                                                            "data": {"authMethods": []}}})
                continue
            sid = f"sess-{os.getpid()}-{int(time.time() * 1000) % 100000}"
            st = load_state()
            st.setdefault("sessions", []).append(sid)
            st.setdefault("cwd", {})[sid] = params.get("cwd")
            save_state(st)
            out({"jsonrpc": "2.0", "id": rid, "result": {"sessionId": sid}})
        elif method == "session/load":
            st = load_state()
            sid = params.get("sessionId")
            if not can_load or sid not in st.get("sessions", []):
                out({"jsonrpc": "2.0", "id": rid, "error": {"code": -32602, "message": "Unknown sessionId: %s" % sid}})
                continue
            st.setdefault("cwd", {})[sid] = params.get("cwd")
            save_state(st)
            # 過去の会話の再生（クライアントは捨てる）
            update(sid, {"sessionUpdate": "user_message_chunk", "content": {"type": "text", "text": "REPLAYED-USER"}})
            chunk(sid, "REPLAYED-ASSISTANT")
            out({"jsonrpc": "2.0", "id": rid, "result": {}})
        elif method == "session/prompt":
            handle_prompt(rid, params)
        elif method == "session/close":
            out({"jsonrpc": "2.0", "id": rid, "result": {}})
        elif rid is not None and method:
            out({"jsonrpc": "2.0", "id": rid, "error": {"code": -32601, "message": "Method not found"}})


main()
