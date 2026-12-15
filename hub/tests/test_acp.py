"""ACP クライアント（adapters/acp.py）を、偽の ACP エージェント（tests/fake_acp.py）で試す。"""
import json
import os

from hoshikuzu_hub.procutil import pid_alive
from conftest import client, fake_acp_agent, run, running_hub, submit_msg, v3_config, wait_for


def acp_cfg(repo, tmp_path, env=None, **agent_extra):
    log = tmp_path / "acp.jsonl"
    e = {"FAKE_ACP_LOG": str(log), **(env or {})}
    agent = fake_acp_agent(env=e, **agent_extra)
    agent.setdefault("require_approval", True)
    return v3_config(repo, {"fa": agent}, heroine_agent="fa"), log


def read_log(log):
    if not log.exists():
        return []
    return [json.loads(x) for x in log.read_text(encoding="utf-8").splitlines() if x.strip()]


def methods(log):
    return [m.get("method") for m in read_log(log) if m.get("method")]


def prompts(log):
    return [m for m in read_log(log) if m.get("method") == "session/prompt"]


async def start_task(c, task_id="a-1", prompt="畑を耕して"):
    await c.send(submit_msg(task_id, prompt))
    q = await c.next(lambda m: m["type"] == "question" and m["task_id"] == task_id)
    assert q["kind"] == "approval"
    await c.send({"type": "answer", "task_id": task_id, "question_id": q["question_id"], "option_id": "allow"})
    return q


def test_initialize_session_new_prompt_and_translation(data_dir, repo, tmp_path):
    raw, log = acp_cfg(repo, tmp_path)

    async def body():
        async with running_hub(data_dir, **raw) as hub:
            async with client(hub, protocol=3) as c:
                await start_task(c, "a-1", "畑を耕して。🌱 [write]")
                rr = await c.next("result_ready")
                assert "完了: 畑を耕して。🌱 [write]" in rr["summary"]
                # 途中の発言が say に、ツール呼び出しが progress になる
                assert any("取りかかります" in m["text"] for m in c.of("say", "a-1"))
                assert any("hello.txt" in m["step"] or "Write" in m["step"] for m in c.of("progress", "a-1")), c.of("progress")
                wt = hub.cfg.worktrees_dir / "a-1"
                assert (wt / "hello.txt").read_text(encoding="utf-8") == "こんにちは\n"
                assert rr["usage"]["known"] is False, "何も報告しないエージェントの usage は不明"
                msgs = read_log(log)
                init = next(m for m in msgs if m.get("method") == "initialize")
                caps = init["params"]["clientCapabilities"]
                assert not caps.get("terminal") and not any((caps.get("fs") or {}).values())
                assert init["params"]["protocolVersion"] == 1
                new = next(m for m in msgs if m.get("method") == "session/new")
                assert os.path.realpath(new["params"]["cwd"]) == os.path.realpath(str(wt)), "cwd は worktree"
                assert new["params"].get("mcpServers") == []
                text = prompts(log)[0]["params"]["prompt"][0]
                assert text["type"] == "text" and "畑を耕して。🌱" in text["text"] and "QUESTION:" in text["text"]
    run(body())


def test_permission_request_waits_until_answered(data_dir, repo, tmp_path):
    waiting = tmp_path / "waiting"
    raw, log = acp_cfg(repo, tmp_path, env={"FAKE_ACP_WAITING": str(waiting)})

    async def body():
        async with running_hub(data_dir, **raw) as hub:
            async with client(hub, protocol=3) as c:
                await start_task(c, "p-1", "依存を入れて [perm]")
                q = await c.next(lambda m: m["type"] == "question" and m["kind"] == "permission")
                assert "npm install" in q["text"]
                assert [(o["id"], o["kind"]) for o in q["options"]] == [("allow-once", "allow_once"),
                                                                       ("reject-once", "reject_once")]
                # 偽エージェントは、応答を待って止まっている
                await wait_for(waiting.exists)
                got = await c.drain(0.5)
                assert not [m for m in got if m["type"] in ("result_ready", "result")]
                assert waiting.exists(), "答えを待っているあいだはエージェントが止まったまま"
                await c.send({"type": "answer", "task_id": "p-1", "question_id": q["question_id"], "option_id": "allow-once"})
                rr = await c.next("result_ready")
                assert "permission=selected:allow-once" in rr["summary"]
                assert not waiting.exists()
                # 2回目（差し戻し）では却下側の選択肢を選ぶ
                await c.send({"type": "review", "task_id": "p-1", "decision": "revise", "text": "もう一度 [perm]"})
                q2 = await c.next(lambda m: m["type"] == "question" and m["kind"] == "permission"
                                  and m["question_id"] != q["question_id"])
                await c.send({"type": "answer", "task_id": "p-1", "question_id": q2["question_id"], "option_id": "reject-once"})
                rr2 = await c.next(lambda m: m["type"] == "result_ready" and m["round"] == 2)
                assert "permission=selected:reject-once" in rr2["summary"]
    run(body())


def test_cancel_while_permission_pending_sends_session_cancel(data_dir, repo, tmp_path):
    waiting = tmp_path / "waiting"
    raw, log = acp_cfg(repo, tmp_path, env={"FAKE_ACP_WAITING": str(waiting)})

    async def body():
        async with running_hub(data_dir, **raw) as hub:
            async with client(hub, protocol=3) as c:
                await start_task(c, "p-2", "[perm]")
                await c.next(lambda m: m["type"] == "question" and m["kind"] == "permission")
                await wait_for(waiting.exists)
                pid = hub.tasks.live["p-2"].adapter.proc.pid
                await c.send({"type": "cancel", "task_id": "p-2"})
                res = await c.next("result")
                assert res["status"] == "cancelled"
                assert "session/cancel" in methods(log)
                assert "p-2" not in hub.tasks.live
                await wait_for(lambda: not pid_alive(pid), 10)
    run(body())


def test_v2_client_answers_acp_permission_with_approve(data_dir, repo, tmp_path):
    raw, log = acp_cfg(repo, tmp_path)

    async def body():
        async with running_hub(data_dir, **raw) as hub:
            async with client(hub, protocol=3) as c3, client(hub, protocol=2) as c2:
                await c3.send(submit_msg("v2-1", "[perm]"))
                a = await c2.next("approval_request")
                await c2.send({"type": "approve", "task_id": "v2-1", "request_id": a["request_id"], "decision": "allow"})
                b = await c2.next(lambda m: m["type"] == "approval_request" and m["request_id"] != a["request_id"])
                assert "npm install" in b["title"]
                await c2.send({"type": "approve", "task_id": "v2-1", "request_id": b["request_id"], "decision": "allow"})
                rr = await c3.next("result_ready")
                assert "permission=selected:allow-once" in rr["summary"]
    run(body())


def test_clarify_question_from_final_text(data_dir, repo, tmp_path):
    raw, log = acp_cfg(repo, tmp_path)

    async def body():
        async with running_hub(data_dir, **raw) as hub:
            async with client(hub, protocol=3) as c:
                await start_task(c, "q-1", "設計して [question]")
                q = await c.next(lambda m: m["type"] == "question" and m["kind"] == "clarify")
                assert q["text"] == "どちらの設計にしますか？"
                assert [o["label"] for o in q["options"]] == ["小さく作る", "丁寧に作る"]
                await c.send({"type": "answer", "task_id": "q-1", "question_id": q["question_id"],
                              "option_id": q["options"][0]["id"]})
                rr = await c.next("result_ready")
                ps = prompts(log)
                assert len(ps) == 2, "答えは同じセッションの次のプロンプトになる"
                assert ps[0]["params"]["sessionId"] == ps[1]["params"]["sessionId"]
                assert "小さく作る" in ps[1]["params"]["prompt"][0]["text"]
                assert rr["round"] == 1
    run(body())


def test_usage_comes_from_prompt_response_and_sums_over_rounds(data_dir, repo, tmp_path):
    raw, log = acp_cfg(repo, tmp_path)

    async def body():
        async with running_hub(data_dir, **raw) as hub:
            async with client(hub, protocol=3) as c:
                await start_task(c, "u-1", "[usage]")
                rr = await c.next("result_ready")
                assert rr["usage"] == {"total_tokens": 1700, "known": True, "input_tokens": 1000, "output_tokens": 500,
                                       "cache_write_tokens": 50, "cache_read_tokens": 150}
                await c.send({"type": "review", "task_id": "u-1", "decision": "revise", "text": "もう一度 [usage]"})
                rr2 = await c.next(lambda m: m["type"] == "result_ready" and m["round"] == 2)
                assert rr2["usage"]["total_tokens"] == 3400 and rr2["usage"]["input_tokens"] == 2000
                await c.send({"type": "review", "task_id": "u-1", "decision": "approve"})
                res = await c.next("result")
                assert res["usage"]["total_tokens"] == 3400
    run(body())


def test_fs_and_terminal_requests_are_refused(data_dir, repo, tmp_path):
    raw, log = acp_cfg(repo, tmp_path)

    async def body():
        async with running_hub(data_dir, **raw) as hub:
            async with client(hub, protocol=3) as c:
                await start_task(c, "f-1", "[fs]")
                rr = await c.next("result_ready")
                assert "fs error=-32601" in rr["summary"]
    run(body())


def test_resume_with_session_load_after_process_closed(data_dir, repo, tmp_path):
    state = tmp_path / "state.json"
    raw, log = acp_cfg(repo, tmp_path, env={"FAKE_ACP_LOAD": "1", "FAKE_ACP_STATE": str(state)},
                       capabilities={"permission_requests": True, "clarify": True, "resume": True, "usage": True})
    raw["idle_close_sec"] = 0.3

    async def body():
        async with running_hub(data_dir, **raw) as hub:
            async with client(hub, protocol=3) as c:
                await start_task(c, "l-1", "最初の依頼")
                await c.next("result_ready")
                await wait_for(lambda: not hub.tasks.live["l-1"].adapter.alive)
                n_init = methods(log).count("initialize")
                await c.send({"type": "review", "task_id": "l-1", "decision": "revise", "text": "ここを直して"})
                rr = await c.next(lambda m: m["type"] == "result_ready" and m["round"] == 2)
                ms = methods(log)
                assert ms.count("initialize") == n_init + 1 and "session/load" in ms
                assert ms.count("session/new") == 1, "新しいセッションは作らない"
                load = next(m for m in read_log(log) if m.get("method") == "session/load")
                ps = prompts(log)
                assert load["params"]["sessionId"] == ps[0]["params"]["sessionId"] == ps[1]["params"]["sessionId"]
                # 再生された過去の発言は、対話にも結果にも混ざらない
                assert "REPLAYED" not in rr["summary"]
                assert not [m for m in c.received if "REPLAYED" in json.dumps(m, ensure_ascii=False)]
                assert "ここを直して" in ps[1]["params"]["prompt"][0]["text"]
                assert any("再開" in e["text"] for e in hub.tasks.history("l-1")["entries"] if e["kind"] == "system")
    run(body())


def test_new_session_with_summary_when_agent_cannot_load(data_dir, repo, tmp_path):
    raw, log = acp_cfg(repo, tmp_path, capabilities={"permission_requests": True, "clarify": True, "resume": True})
    raw["idle_close_sec"] = 0.3   # 設定は resume を名乗るが、エージェントは loadSession を名乗らない

    async def body():
        async with running_hub(data_dir, **raw) as hub:
            async with client(hub, protocol=3) as c:
                await start_task(c, "n-1", "最初の依頼")
                await c.next("result_ready")
                await wait_for(lambda: not hub.tasks.live["n-1"].adapter.alive)
                await c.send({"type": "review", "task_id": "n-1", "decision": "revise", "text": "ここを直して"})
                await c.next(lambda m: m["type"] == "result_ready" and m["round"] == 2)
                ms = methods(log)
                assert "session/load" not in ms and ms.count("session/new") == 2
                last = prompts(log)[-1]["params"]["prompt"][0]["text"]
                assert "最初の依頼" in last and "ここを直して" in last and "完了: 最初の依頼" in last
                hist = [e["text"] for e in hub.tasks.history("n-1")["entries"] if e["kind"] == "system"]
                assert any("新しいセッション" in t for t in hist), hist
    run(body())


def test_auth_error_is_reported_in_japanese(data_dir, repo, tmp_path):
    raw, log = acp_cfg(repo, tmp_path, env={"FAKE_ACP_NEW_ERROR": "Authentication required: Configure an API key"})

    async def body():
        async with running_hub(data_dir, **raw) as hub:
            async with client(hub, protocol=3) as c:
                await start_task(c, "e-1")
                res = await c.next("result")
                assert res["status"] == "failure" and "認証" in res["summary"]
                assert "e-1" not in hub.tasks.live
    run(body())


def test_agent_dying_midway_and_refusal_fail_the_task(data_dir, repo, tmp_path):
    raw, log = acp_cfg(repo, tmp_path)

    async def body():
        async with running_hub(data_dir, **raw) as hub:
            async with client(hub, protocol=3) as c:
                await start_task(c, "d-1", "[die]")
                res = await c.next("result")
                assert res["status"] == "failure" and ("終了" in res["summary"] or "プロセス" in res["summary"]), res
                await c.send({"type": "ack", "task_id": "d-1"})
                await start_task(c, "d-2", "[refuse]")
                res = await c.next(lambda m: m["type"] == "result" and m["task_id"] == "d-2")
                assert res["status"] == "failure"
    run(body())


def test_cancel_kills_hung_agent_process(data_dir, repo, tmp_path):
    raw, log = acp_cfg(repo, tmp_path)

    async def body():
        async with running_hub(data_dir, **raw) as hub:
            async with client(hub, protocol=3) as c:
                await start_task(c, "h-1", "[hang]")
                await wait_for(lambda: prompts(log))
                pid = hub.tasks.live["h-1"].adapter.proc.pid
                await c.send({"type": "cancel", "task_id": "h-1"})
                res = await c.next("result")
                assert res["status"] == "cancelled"
                await wait_for(lambda: not pid_alive(pid), 10)
    run(body())


def test_hub_stop_closes_agent_process(data_dir, repo, tmp_path):
    raw, log = acp_cfg(repo, tmp_path)

    async def body():
        pid = None
        async with running_hub(data_dir, **raw) as hub:
            async with client(hub, protocol=3) as c:
                await start_task(c, "j-1", "日本語のプロンプト")
                await c.next("result_ready")
                pid = hub.tasks.live["j-1"].adapter.proc.pid
                assert pid_alive(pid)
        await wait_for(lambda: not pid_alive(pid), 10)
    run(body())
