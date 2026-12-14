"""claude-code アダプタ：stream-json の変換（記録した fixture）、偽 CLI での実行、worktree 隔離、キャンセル。"""
import asyncio
import json
import os
from pathlib import Path

from conftest import FIXTURE, REAL_FIXTURE, client, fake_claude_agent, git, run, running_hub, wait_for
from hoshikuzu_hub.adapters.base import TaskContext
from hoshikuzu_hub.adapters.claude_code import ClaudeCodeAdapter, estimate_pct, tool_step
from hoshikuzu_hub.procutil import pid_alive


def _ctx(tmp_path, events, cwd="C:/work/tree"):
    async def emit(ev):
        events.append(ev)
    return TaskContext(task_id="fx", agent={"command": "claude", "max_turns": 5}, quest={}, params={},
                       cwd=Path(cwd), prompt="p", log_path=tmp_path / "fx.jsonl", emit=emit)


def test_fixture_converts_to_protocol_events(tmp_path):
    lines = [json.loads(l) for l in FIXTURE.read_text(encoding="utf-8").splitlines() if l.strip()]
    events = []
    cwd = next((l.get("cwd") for l in lines if l.get("type") == "system"), "C:/w")
    ad = ClaudeCodeAdapter(_ctx(tmp_path, events, cwd))
    ad.sent = 1

    async def body():
        for ev in lines:
            await ad.handle_event(ev)
    asyncio.run(body())
    says = [e["text"] for e in events if e["type"] == "say"]
    steps = [e["step"] for e in events if e["type"] == "progress"]
    pcts = [e["pct"] for e in events if e["type"] == "progress"]
    assert says, "assistant のテキストは say になる"
    assert all(len(s) <= 60 for s in says), says
    assert any(any("\u3040" <= ch <= "\u30ff" or "\u4e00" <= ch <= "\u9fff" for ch in s) for s in says), "日本語が通る"
    assert steps[0] == "準備"
    assert any(s.startswith(("Write: ", "Edit: ")) and "hello.txt" in s for s in steps), steps
    assert all("/" not in s.split(": ", 1)[1] for s in steps if s.startswith(("Write: ", "Edit: "))), "worktree からの相対パス"
    assert pcts == sorted(pcts) and pcts[-1] <= 90
    assert ad.last_result and ad.last_result["subtype"] == "success"
    assert ad.results == 1


def test_real_recorded_stream_with_interrupt_turn(tmp_path):
    """PC の claude 2.1.346 で実際に記録した出力（割り込みが2ターン目として処理され、どちらも API エラー）。"""
    lines = [json.loads(l) for l in REAL_FIXTURE.read_text(encoding="utf-8").splitlines() if l.strip()]
    events = []
    ad = ClaudeCodeAdapter(_ctx(tmp_path, events))
    ad.sent = 2  # 最初のプロンプト＋割り込み

    async def body():
        for ev in lines:
            await ad.handle_event(ev)
    asyncio.run(body())
    replays = [l for l in lines if l.get("type") == "user" and l.get("isReplay")]
    assert len(replays) == 2 and "おやすみ" in json.dumps(replays[1], ensure_ascii=False), "割り込みは次のターンになる"
    assert ad.results == 2, "送ったメッセージの数だけ result が出る"
    assert ad.last_result["is_error"] is True and ad.last_result["subtype"] == "success"
    says = [e["text"] for e in events if e["type"] == "say"]
    assert says and all(len(s) <= 60 for s in says)
    assert [e["step"] for e in events if e["type"] == "progress"][0] == "準備"


def test_tool_step_and_pct():
    assert tool_step("Edit", {"file_path": "C:\\w\\src\\foo.ts"}, "C:\\w") == "Edit: src/foo.ts"
    assert tool_step("Bash", {"command": "git   status"}) == "Bash: git status"
    assert tool_step("Grep", {"pattern": "TODO"}) == "Grep: TODO"
    assert tool_step("TodoWrite", {}) == "TodoWrite"
    assert len(tool_step("Bash", {"command": "x" * 200})) <= 48
    assert estimate_pct(0) == 5 and estimate_pct(1) > 5 and 89.9 <= estimate_pct(100) <= 90


def test_cli_args_match_help_flags(tmp_path):
    ad = ClaudeCodeAdapter(_ctx(tmp_path, []))
    args = ad.cli_args()
    for flag in ("-p", "--output-format", "stream-json", "--input-format", "--verbose", "--replay-user-messages",
                 "--permission-mode", "acceptEdits", "--permission-prompts", "none", "--max-turns"):
        assert flag in args
    assert "--dangerously-skip-permissions" not in args


def _quests(repo, **extra):
    q = {"id": "q_claude", "title": "あいさつを書く", "agent": "fake", "project": str(repo), "base": "main",
         "prompt": "hello.txt に「こんにちは」と書いてください。"}
    q.update(extra)
    return [q]


def test_fake_claude_approve_run_worktree(data_dir, repo, tmp_path, monkeypatch):
    marker = tmp_path / "started.marker"
    monkeypatch.setenv("FAKE_FIXTURE", str(FIXTURE))
    monkeypatch.setenv("FAKE_WRITE", "hello.txt")
    monkeypatch.setenv("FAKE_MARKER", str(marker))
    head_before = git(repo, "rev-parse", "HEAD")
    branch_before = git(repo, "branch", "--show-current")

    async def body():
        async with running_hub(data_dir, agents={"fake": fake_claude_agent()}, quests=_quests(repo)) as hub:
            async with client(hub) as c:
                await c.send({"type": "submit", "task_id": "cc-1", "quest_id": "q_claude"})
                req = await c.next("approval_request")
                d = req["detail"]
                assert d["branch"] == "hoshikuzu/cc-1" and d["base"] == "main"
                assert d["permission_mode"] == "acceptEdits" and d["allowed_tools"] == ["Read", "Edit", "Write"]
                assert Path(d["worktree"]).name == "cc-1"
                await asyncio.sleep(0.5)
                assert not marker.exists(), "承認前にプロセスを起動しない"
                assert not Path(d["worktree"]).exists(), "承認前に worktree を作らない"
                await c.send({"type": "approve", "task_id": "cc-1", "request_id": req["request_id"], "decision": "allow"})
                res = await c.next("result", timeout=30)
                assert res["status"] == "success", res
                assert "hoshikuzu/cc-1" in res["summary"] and "hello.txt" in res["summary"]
                says = [m["text"] for m in c.of("say", "cc-1")]
                assert says and all(len(s) <= 60 for s in says)
                assert any("Write: hello.txt" == m["step"] for m in c.of("progress", "cc-1"))
                wt = Path(d["worktree"])
                assert (wt / "hello.txt").read_text(encoding="utf-8").startswith("こんにちは")
                log = data_dir / "logs" / "cc-1.jsonl"
                assert log.exists() and "hello.txt" in log.read_text(encoding="utf-8")
                return d
    d = run(body())
    assert marker.exists()
    # worktree は hoshikuzu/<task_id> ブランチ、メインのチェックアウトは変わらない
    assert "hoshikuzu/cc-1" in git(repo, "branch", "--list", "hoshikuzu/*")
    assert git(repo, "rev-parse", "HEAD") == head_before
    assert git(repo, "branch", "--show-current") == branch_before
    assert git(repo, "status", "--porcelain") == ""
    assert not (repo / "hello.txt").exists()
    assert Path(d["worktree"]).exists(), "worktree はユーザーが確認できるよう残す"


def test_fake_claude_interrupt_round_trip(data_dir, repo, monkeypatch):
    monkeypatch.setenv("FAKE_FIXTURE", str(FIXTURE))
    monkeypatch.setenv("FAKE_DELAY", "0.4")

    async def body():
        async with running_hub(data_dir, agents={"fake": fake_claude_agent()}, quests=_quests(repo),
                               require_approval=False) as hub:
            async with client(hub) as c:
                await c.send({"type": "submit", "task_id": "cc-int", "quest_id": "q_claude"})
                await c.next("started")
                await c.next(lambda m: m.get("type") == "progress" and m["step"] == "準備", timeout=15)
                await c.send({"type": "interrupt", "task_id": "cc-int", "text": "2行目に「おやすみ」も"})
                ack = await c.next(lambda m: m.get("type") == "say" and "受け取ったよ" in m["text"])
                assert "おやすみ" in ack["text"]
                reply = await c.next(lambda m: m.get("type") == "say" and "を受け取りました" in m["text"], timeout=20)
                assert "おやすみ" in reply["text"]
                res = await c.next("result", timeout=20)
                assert res["status"] == "success", res
                log = (data_dir / "logs" / "cc-int.jsonl").read_text(encoding="utf-8")
                assert "interrupt delivered" in log
    run(body())


def test_fake_claude_error_result_is_failure(data_dir, repo, monkeypatch):
    # 記録した実出力：subtype は success でも is_error が true なら失敗
    monkeypatch.setenv("FAKE_FIXTURE", str(REAL_FIXTURE))

    async def body():
        async with running_hub(data_dir, agents={"fake": fake_claude_agent()}, quests=_quests(repo),
                               require_approval=False) as hub:
            async with client(hub) as c:
                await c.send({"type": "submit", "task_id": "cc-err", "quest_id": "q_claude"})
                res = await c.next("result", timeout=30)
                assert res["status"] == "failure" and "not_found_error" in res["summary"], res
    run(body())


def test_cancel_kills_process_tree(data_dir, repo, tmp_path, monkeypatch):
    pidfile = tmp_path / "pids.txt"
    monkeypatch.setenv("FAKE_FIXTURE", str(FIXTURE))
    monkeypatch.setenv("FAKE_CHILD_PIDFILE", str(pidfile))
    monkeypatch.setenv("FAKE_HANG", "1")

    async def body():
        async with running_hub(data_dir, agents={"fake": fake_claude_agent()}, quests=_quests(repo),
                               require_approval=False) as hub:
            async with client(hub) as c:
                await c.send({"type": "submit", "task_id": "cc-kill", "quest_id": "q_claude"})
                await c.next(lambda m: m.get("type") == "progress" and m["step"] == "準備", timeout=20)
                await wait_for(lambda: pidfile.exists() and pidfile.read_text().strip() != "", 10)
                parent, child = (int(x) for x in pidfile.read_text().split())
                assert pid_alive(parent) and pid_alive(child)
                await c.send({"type": "cancel", "task_id": "cc-kill"})
                res = await c.next("result", timeout=15)
                assert res["status"] == "cancelled"
                await wait_for(lambda: not pid_alive(parent) and not pid_alive(child), 10)
    run(body())
