"""submit → (承認) → 実行 → result → ack、interrupt、cancel、再接続、再起動、受け入れ確認。"""
import asyncio
import sys

from conftest import client, git, make_hub, run, running_hub, wait_for

FAST = {"steps": [{"name": "読む", "say": "読むね"}, {"name": "書く", "say": "書くね"}], "step_seconds": 0.05}


def test_submit_mock_runs_to_result_and_ack(data_dir):
    async def body():
        async with running_hub(data_dir) as hub:
            async with client(hub) as c:
                await c.send({"type": "submit", "task_id": "t-1", "quest_id": "q_game_side", "agent": "mock",
                              "params": {"title": "ゲーム側の依頼", **FAST}})
                started = await c.next("started")
                assert started == {"type": "started", "task_id": "t-1", "agent": "mock"}
                res = await c.next("result")
                assert res["task_id"] == "t-1" and res["status"] == "success"
                assert "ゲーム側の依頼" in res["summary"]
                says = [m["text"] for m in c.of("say", "t-1")]
                assert "読むね" in says and "書くね" in says
                pcts = [m["pct"] for m in c.of("progress", "t-1")]
                assert pcts == sorted(pcts) and pcts[-1] == 100
                assert not c.of("approval_request"), "mock は承認を求めない"
                # ack されるまで snapshot に残る
                await c.send({"type": "hello", "protocol": 2, "token": hub.token})
                snap = await c.next("snapshot")
                assert [t["task_id"] for t in snap["tasks"]] == ["t-1"]
                t = snap["tasks"][0]
                assert t["status"] == "success" and t["pct"] == 100 and t["last_say"] == "書くね"
                assert {"task_id", "quest_id", "agent", "status", "pct", "step", "last_say", "summary"} <= set(t)
                await c.send({"type": "ack", "task_id": "t-1"})
                await c.send({"type": "ack", "task_id": "t-1"})  # 2回目も害はない
                await c.send({"type": "hello", "protocol": 2, "token": hub.token})
                assert (await c.next("snapshot"))["tasks"] == []
                assert not [e for e in c.of("error")], c.of("error")
                # 同じ task_id の再提出は拒否（報酬はタスクごとに1回）
                await c.send({"type": "submit", "task_id": "t-1", "quest_id": "q_game_side", "agent": "mock"})
                assert (await c.next("error"))["task_id"] == "t-1"
    run(body())


def test_invalid_submits(data_dir):
    async def body():
        async with running_hub(data_dir) as hub:
            async with client(hub) as c:
                await c.send({"type": "submit", "task_id": "../evil", "quest_id": "q"})
                assert "task_id" in (await c.next("error"))["message"]
                await c.send({"type": "submit", "task_id": "t-2", "quest_id": "q", "agent": "claude"})
                assert "mock" in (await c.next("error"))["message"], "Hub に無いクエストで実 CLI は動かせない"
                await c.send({"type": "submit", "task_id": "t-3", "quest_id": "q", "agent": "nobody"})
                assert (await c.next("error"))["task_id"] == "t-3"
                await c.send({"type": "ack", "task_id": "nope"})
                assert (await c.next("error"))["type"] == "error"
    run(body())


APPROVE_AGENTS = {"mock_approve": {"adapter": "mock", "name": "承認が要るモック", "require_approval": True}}
APPROVE_QUESTS = [{"id": "q_ok", "title": "承認つき依頼", "agent": "mock_approve", "prompt": "やって",
                   "params": FAST}]


def test_approval_allow(data_dir):
    async def body():
        async with running_hub(data_dir, agents=APPROVE_AGENTS, quests=APPROVE_QUESTS) as hub:
            async with client(hub) as c:
                await c.send({"type": "submit", "task_id": "a-1", "quest_id": "q_ok", "agent": "mock_approve"})
                req = await c.next("approval_request")
                assert req["task_id"] == "a-1" and req["request_id"] and "承認つき依頼" in req["title"]
                d = req["detail"]
                for k in ("agent", "project", "base", "branch", "worktree", "prompt", "permission_mode",
                          "allowed_tools", "acceptance"):
                    assert k in d, k
                assert d["prompt"] == "やって"
                await asyncio.sleep(0.3)
                assert not c.of("started", "a-1"), "承認前に始めない"
                await c.send({"type": "approve", "task_id": "a-1", "request_id": "wrong", "decision": "allow"})
                assert (await c.next("error"))["task_id"] == "a-1"
                await c.send({"type": "approve", "task_id": "a-1", "request_id": req["request_id"], "decision": "allow"})
                await c.next("started")
                assert (await c.next("result"))["status"] == "success"
    run(body())


def test_approval_deny_and_pending_in_snapshot(data_dir):
    async def body():
        async with running_hub(data_dir, agents=APPROVE_AGENTS, quests=APPROVE_QUESTS) as hub:
            async with client(hub) as c:
                await c.send({"type": "submit", "task_id": "a-2", "quest_id": "q_ok"})
                req = await c.next("approval_request")
            # 再接続：承認待ちが snapshot に入っている
            async with client(hub) as c2:
                [t] = c2.snapshot["tasks"]
                assert t["status"] == "awaiting_approval"
                assert t["pending_approval"]["request_id"] == req["request_id"]
                assert t["pending_approval"]["detail"]["prompt"] == "やって"
                await c2.send({"type": "approve", "task_id": "a-2", "request_id": req["request_id"], "decision": "deny"})
                res = await c2.next("result")
                assert res["status"] == "failure" and "却下" in res["summary"]
                assert not c2.of("started", "a-2")
    run(body())


def test_mock_interrupt_reply(data_dir):
    async def body():
        async with running_hub(data_dir) as hub:
            async with client(hub) as c:
                await c.send({"type": "submit", "task_id": "i-1", "quest_id": "q", "agent": "mock",
                              "params": {"steps": [{"name": "下調べ", "say": ""}], "step_seconds": 2}})
                await c.next("progress")
                await c.send({"type": "interrupt", "task_id": "i-1", "text": "屋根の上もお願い"})
                say = await c.next(lambda m: m.get("type") == "say" and "屋根の上もお願い" in m["text"])
                assert "下調べ" in say["text"]
                await c.send({"type": "cancel", "task_id": "i-1"})
                res = await c.next("result")
                assert res["status"] == "cancelled"
                await c.send({"type": "interrupt", "task_id": "i-1", "text": "まだいる？"})
                assert (await c.next("error"))["task_id"] == "i-1"
    run(body())


def test_reconnect_gets_result_once_until_ack(data_dir):
    async def body():
        async with running_hub(data_dir) as hub:
            async with client(hub) as c:
                await c.send({"type": "submit", "task_id": "r-1", "quest_id": "q", "agent": "mock",
                              "params": {"steps": ["a", "b", "c"], "step_seconds": 0.2}})
                await c.next("started")
            # 切断中も作業は続く
            await wait_for(lambda: hub.store.get("r-1")["status"] == "success", 10)
            async with client(hub) as c2:
                [t] = c2.snapshot["tasks"]
                assert t["task_id"] == "r-1" and t["status"] == "success" and t["summary"]
                extra = await c2.drain(0.5)
                assert not [m for m in extra if m.get("type") == "result"], "result は snapshot の1回だけ"
                await c2.send({"type": "ack", "task_id": "r-1"})
                await c2.drain(0.2)
            async with client(hub) as c3:
                assert c3.snapshot["tasks"] == []
    run(body())


def test_restart_marks_running_failed_and_keeps_unacked_result(data_dir):
    async def body():
        hub = make_hub(data_dir)
        await hub.start()
        async with client(hub) as c:
            await c.send({"type": "submit", "task_id": "done-1", "quest_id": "q", "agent": "mock",
                          "params": {"steps": ["a"], "step_seconds": 0.05}})
            await c.next(lambda m: m.get("type") == "result" and m["task_id"] == "done-1")
            await c.send({"type": "submit", "task_id": "slow-1", "quest_id": "q", "agent": "mock",
                          "params": {"steps": ["a"], "step_seconds": 30}})
            await c.next(lambda m: m.get("type") == "started" and m["task_id"] == "slow-1")
        await hub.stop(graceful=False)  # 異常終了の模擬：DB は実行中のまま
        hub2 = make_hub(data_dir)
        await hub2.start()
        try:
            async with client(hub2) as c2:
                tasks = {t["task_id"]: t for t in c2.snapshot["tasks"]}
                assert tasks["done-1"]["status"] == "success"
                assert tasks["slow-1"]["status"] == "failure"
                assert "再起動" in tasks["slow-1"]["summary"]
        finally:
            await hub2.stop()
    run(body())


def _acceptance_quests(repo, ok: bool, form: str):
    code = 0 if ok else 3
    if form == "argv":
        acc = [sys.executable, "-c", f"import sys, pathlib; print('受け入れ'); sys.exit({code})"]
    else:
        acc = f"exit {code}"
    return [{"id": "q_acc", "title": "受け入れつき", "agent": "mock", "project": str(repo), "base": "main",
             "acceptance": acc, "params": {"steps": ["a"], "step_seconds": 0.05}}]


def _acceptance_case(data_dir, repo, ok, form):
    async def body():
        async with running_hub(data_dir, quests=_acceptance_quests(repo, ok, form)) as hub:
            async with client(hub) as c:
                await c.send({"type": "submit", "task_id": f"acc-{form}-{ok}", "quest_id": "q_acc"})
                res = await c.next("result", timeout=30)
                steps = [m["step"] for m in c.of("progress")]
                assert "受け入れ確認" in steps
                return res
    return run(body())


def test_acceptance_success(data_dir, repo):
    res = _acceptance_case(data_dir, repo, True, "argv")
    assert res["status"] == "success", res
    assert "hoshikuzu/acc-argv-True" in res["summary"]


def test_acceptance_failure(data_dir, repo):
    res = _acceptance_case(data_dir, repo, False, "argv")
    assert res["status"] == "failure" and "終了コード 3" in res["summary"], res


def test_acceptance_shell_string(data_dir, repo):
    assert _acceptance_case(data_dir, repo, True, "shell")["status"] == "success"
    res = _acceptance_case(data_dir, repo, False, "shell")
    assert res["status"] == "failure", res


def test_acceptance_timeout(data_dir, repo):
    quests = [{"id": "q_slow", "title": "遅い受け入れ", "agent": "mock", "project": str(repo), "base": "main",
               "acceptance": [sys.executable, "-c", "import time; time.sleep(30)"], "acceptance_timeout_sec": 0.5,
               "params": {"steps": ["a"], "step_seconds": 0.05}}]

    async def body():
        async with running_hub(data_dir, quests=quests) as hub:
            async with client(hub) as c:
                await c.send({"type": "submit", "task_id": "slow-acc", "quest_id": "q_slow"})
                res = await c.next("result", timeout=20)
                assert res["status"] == "failure" and "終わりませんでした" in res["summary"]
    run(body())
