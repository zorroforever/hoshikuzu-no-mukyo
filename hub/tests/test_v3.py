"""プロトコル v3：委託・質問・差し戻し・usage・対話ログ（mock アダプタの scenario で動かす）。"""
import asyncio
import sys

from conftest import client, git, make_hub, run, running_hub, submit_msg, v3_config, wait_for

FAST = {"step_seconds": 0.02, "steps": [{"name": "読む", "say": "読むね"}, {"name": "書く", "say": "書くね"}]}


def mock_agent(turns, **extra):
    a = {"adapter": "mock", "name": "仮のヒロイン", "require_approval": True, "scenario": {"turns": turns}}
    a.update(extra)
    return a


def cfg(repo, turns, heroine_agent="m3", agent_extra=None, **raw):
    agents = {"m3": mock_agent(turns, **(agent_extra or {})), "m3b": mock_agent(turns, **(agent_extra or {}))}
    c = v3_config(repo, agents, heroine_agent=heroine_agent, **raw)
    c["heroines"]["codex"] = {"agent": "m3b"}   # 2人目の担当も、承認が要るモック
    return c


def test_welcome_and_snapshot_v3(data_dir, repo):
    async def body():
        async with running_hub(data_dir, **cfg(repo, [FAST], max_prompt_chars=300, question_timeout_sec=99)) as hub:
            async with client(hub, protocol=3) as c:
                w = c.welcome
                assert w["protocol"] == 3
                assert w["projects"] == [{"id": "p1", "name": "テスト畑"}], "パスはゲームに見せない"
                assert "path" not in str(w["projects"])
                assert {"id": "claude", "agent": "m3"} in w["heroines"]
                assert w["limits"] == {"max_prompt_chars": 300, "question_timeout_sec": 99}
                caps = next(a for a in w["agents"] if a["id"] == "m3")["capabilities"]
                assert caps["permission_requests"] and caps["multi_turn"]
                assert c.snapshot["tasks"] == []
            async with client(hub, protocol=2) as c2:
                assert "projects" not in c2.welcome and c2.welcome["protocol"] == 2
    run(body())


def test_submit_validation(data_dir, repo, tmp_path):
    async def body():
        notgit = tmp_path / "git でない"
        notgit.mkdir()
        raw = cfg(repo, [FAST], max_prompt_chars=50)
        raw["projects"]["nogit"] = {"path": str(notgit)}
        async with running_hub(data_dir, **raw) as hub:
            async with client(hub, protocol=3) as c:
                async def reject(msg, word):
                    await c.send(msg)
                    e = await c.next("error")
                    assert word in e["message"], e
                    assert not c.of("question")
                await reject(submit_msg("v-1", project="elsewhere"), "許可されていない")
                await reject(submit_msg("v-2", project="../../etc"), "許可されていない")
                await reject(submit_msg("v-3", project="nogit"), "git")
                await reject(submit_msg("v-4", prompt="あ" * 51), "長すぎ")
                await reject(submit_msg("v-5", prompt="   "), "prompt")
                await reject(submit_msg("v-6", agent="nobody"), "担当")
                await reject(submit_msg("../x"), "task_id")
                # パスや project の指定を submit に付けても、Hub の設定にあるパス以外は使われない
                await c.send(submit_msg("v-7", project="p1", path="/tmp", base="x"))
                q = await c.next("question")
                assert q["detail"]["worktree"].startswith(str(hub.cfg.worktrees_dir))
                assert q["detail"]["project"] == "p1"
    run(body())


def test_approval_then_run_result_review_and_usage(data_dir, repo):
    """承認 → 実行 → result_ready → 差し戻し → 2回目 → 承認 → result（usage は合計）。"""
    turns = [
        {**FAST, "final": "1回目: {prompt}", "usage": {"input": 100, "output": 50}},
        {**FAST, "final": "2回目（{turn}）: {prompt}", "usage": {"input": 10, "output": 5, "cache_read": 3}},
    ]

    async def body():
        async with running_hub(data_dir, **cfg(repo, turns)) as hub:
            async with client(hub, protocol=3) as c:
                await c.send(submit_msg("r-1", "畑を耕して。日本語と🌱"))
                q = await c.next("question")
                assert q["kind"] == "approval" and q["task_id"] == "r-1" and q["question_id"]
                assert [o["id"] for o in q["options"]] == ["allow", "deny"]
                assert q["detail"]["prompt"] == "畑を耕して。日本語と🌱"
                # 質問に答えるまで走らない
                assert not await c.drain(0.3) or not c.of("started")
                assert not c.of("started")
                await c.send({"type": "answer", "task_id": "r-1", "question_id": q["question_id"], "option_id": "allow"})
                started = await c.next("started")
                assert started["round"] == 1
                rr = await c.next("result_ready")
                assert rr["round"] == 1 and "1回目: 畑を耕して。日本語と🌱" in rr["summary"]
                assert rr["usage"] == {"total_tokens": 150, "known": True, "input_tokens": 100, "output_tokens": 50,
                                       "cache_write_tokens": 0, "cache_read_tokens": 0}
                assert "hoshikuzu/r-1" == rr["branch"]
                # 受け入れ前にレビュー待ちで、結果（result）はまだ出ない
                assert not c.of("result")
                await c.send({"type": "review", "task_id": "r-1", "decision": "revise", "text": "もっと丁寧に"})
                s2 = await c.next(lambda m: m["type"] == "started" and m.get("round") == 2)
                assert s2["task_id"] == "r-1"
                rr2 = await c.next(lambda m: m["type"] == "result_ready" and m["round"] == 2)
                assert "2回目" in rr2["summary"]
                assert rr2["usage"]["total_tokens"] == 168 and rr2["usage"]["cache_read_tokens"] == 3
                await c.send({"type": "review", "task_id": "r-1", "decision": "approve"})
                res = await c.next("result")
                assert res["status"] == "success" and "hoshikuzu/r-1" in res["summary"]
                assert res["usage"]["total_tokens"] == 168
                # 対話ログ
                await c.send({"type": "history", "task_id": "r-1"})
                h = await c.next("history_result")
                kinds = [e["kind"] for e in h["entries"]]
                assert kinds[0] == "prompt" and h["entries"][0]["text"] == "畑を耕して。日本語と🌱"
                for k in ("question", "answer", "say", "result", "review", "revision"):
                    assert k in kinds, (k, kinds)
                assert [e["text"] for e in h["entries"] if e["kind"] == "revision"] == ["もっと丁寧に"]
                assert all(e["ts"] > 0 and e["actor"] for e in h["entries"])
                assert kinds.count("result") == 2 and kinds.count("revision") == 1, kinds
                await c.send({"type": "ack", "task_id": "r-1"})
                await c.send({"type": "history", "task_id": "nope"})
                assert (await c.next("error"))["type"] == "error"
        # worktree はブランチごと残る（マージも push もしない）
        assert "hoshikuzu/r-1" in git(repo, "branch", "--list")
        assert git(repo, "rev-parse", "main").strip() == git(repo, "rev-parse", "HEAD").strip()
    run(body())


def test_permission_waits_then_resumes_with_answer(data_dir, repo):
    turns = [{**FAST, "permission": {"text": "npm install を実行してもよいですか？"},
              "final": "結果={permission}"}]

    async def body():
        async with running_hub(data_dir, **cfg(repo, turns)) as hub:
            async with client(hub, protocol=3) as c:
                await c.send(submit_msg("p-1"))
                await c.send({"type": "answer", "task_id": "p-1", "question_id": (await c.next("question"))["question_id"],
                              "option_id": "allow"})
                q = await c.next(lambda m: m["type"] == "question" and m["kind"] == "permission")
                assert "npm install" in q["text"] and [o["id"] for o in q["options"]] == ["allow", "deny"]
                # 答えるまでは進まない
                got = await c.drain(0.4)
                assert not [m for m in got if m["type"] in ("result_ready", "result")]
                snap = hub.tasks.snapshot()["tasks"][0]
                assert snap["status"] == "waiting_input" and snap["pending_question"]["question_id"] == q["question_id"]
                # 古い question_id・知らない選択肢は拒否される
                await c.send({"type": "answer", "task_id": "p-1", "question_id": "old", "option_id": "allow"})
                assert "question_id" in (await c.next("error"))["message"]
                await c.send({"type": "answer", "task_id": "p-1", "question_id": q["question_id"], "option_id": "zzz"})
                assert "選択肢" in (await c.next("error"))["message"]
                await c.send({"type": "answer", "task_id": "p-1", "question_id": q["question_id"], "text": "自由記述"})
                assert "自由記述" in (await c.next("error"))["message"]
                await c.send({"type": "answer", "task_id": "p-1", "question_id": q["question_id"], "option_id": "deny"})
                rr = await c.next("result_ready")
                assert "却下" in rr["summary"] or "deny" in rr["summary"], rr["summary"]
                # もう一度答えても無効
                await c.send({"type": "answer", "task_id": "p-1", "question_id": q["question_id"], "option_id": "allow"})
                assert (await c.next("error"))["type"] == "error"
    run(body())


def test_clarify_question_from_convention(data_dir, repo):
    turns = [{**FAST, "final": "いったん調べました。", "clarify": {"question": "どちらにしますか？", "choices": ["小さく", "丁寧に"]}},
             {**FAST, "final": "答え={prompt}"}]

    async def body():
        async with running_hub(data_dir, **cfg(repo, turns)) as hub:
            async with client(hub, protocol=3) as c:
                await c.send(submit_msg("c-1"))
                q0 = await c.next("question")
                await c.send({"type": "answer", "task_id": "c-1", "question_id": q0["question_id"], "option_id": "allow"})
                q = await c.next(lambda m: m["type"] == "question" and m["kind"] == "clarify")
                assert q["text"] == "どちらにしますか？" and q["allow_text"] is True
                assert [o["label"] for o in q["options"]] == ["小さく", "丁寧に"]
                assert not c.of("result_ready"), "質問に答えるまでレビューに進まない"
                await c.send({"type": "answer", "task_id": "c-1", "question_id": q["question_id"],
                              "option_id": q["options"][1]["id"], "text": "テストも"})
                rr = await c.next("result_ready")
                assert "丁寧に" in rr["summary"] and "テストも" in rr["summary"]
                assert rr["round"] == 1
                h = hub.tasks.history("c-1")["entries"]
                assert any(e["kind"] == "answer" and "丁寧に" in e["text"] and "テストも" in e["text"] for e in h)
    run(body())


def test_clarify_rules_appended_only_to_clarify_agents(data_dir, repo):
    turns = [{**FAST, "final": "{prompt}"}]

    async def body():
        async with running_hub(data_dir, **cfg(repo, turns)) as hub:
            async with client(hub, protocol=3) as c:
                await c.send(submit_msg("k-1", "元の依頼です"))
                q = await c.next("question")
                await c.send({"type": "answer", "task_id": "k-1", "question_id": q["question_id"], "option_id": "allow"})
                rr = await c.next("result_ready")
                assert "元の依頼です" in rr["summary"] and "QUESTION:" in rr["summary"]
        raw = cfg(repo, turns, agent_extra={"capabilities": {"clarify": False}})
        (data_dir / "b").mkdir()
        async with running_hub(data_dir / "b", **raw) as hub:
            async with client(hub, protocol=3) as c:
                await c.send(submit_msg("k-2", "元の依頼です"))
                q = await c.next("question")
                await c.send({"type": "answer", "task_id": "k-2", "question_id": q["question_id"], "option_id": "allow"})
                rr = await c.next("result_ready")
                assert "QUESTION:" not in rr["summary"]
    run(body())


def test_reconnect_with_pending_question_in_snapshot(data_dir, repo):
    turns = [{**FAST, "permission": {"text": "実行してもよいですか？"}, "final": "ok"}]

    async def body():
        async with running_hub(data_dir, **cfg(repo, turns)) as hub:
            async with client(hub, protocol=3) as c:
                await c.send(submit_msg("d-1"))
                q0 = await c.next("question")
                await c.send({"type": "answer", "task_id": "d-1", "question_id": q0["question_id"], "option_id": "allow"})
                q = await c.next(lambda m: m["type"] == "question" and m["kind"] == "permission")
            # 切断して、つなぎ直す
            async with client(hub, protocol=3) as c2:
                t = c2.snapshot["tasks"][0]
                assert t["status"] == "waiting_input" and t["round"] == 1 and t["heroine"] == "claude"
                assert t["pending_question"] == {"task_id": "d-1", **{k: q[k] for k in q if k != "type" and k != "task_id"}}
                assert t["usage"]["known"] is False
                await c2.send({"type": "answer", "task_id": "d-1", "question_id": q["question_id"], "option_id": "allow"})
                await c2.next("result_ready")
            # 結果を受け取る前に切れても、snapshot にまだ受け取っていない result_ready が入る
            async with client(hub, protocol=3) as c3:
                t = c3.snapshot["tasks"][0]
                assert t["status"] == "awaiting_review" and t["result_ready"]["type"] == "result_ready"
                assert t["result_ready"]["summary"] == "ok"
                assert "pending_question" not in t
            async with client(hub, protocol=2) as c4:
                assert c4.snapshot["tasks"][0]["status"] == "running"
    run(body())


def test_question_timeout_cancels_task(data_dir, repo):
    turns = [{**FAST, "permission": {"text": "実行してもよいですか？"}, "final": "ok"}]

    async def body():
        async with running_hub(data_dir, question_timeout_sec=0.6, **cfg(repo, turns)) as hub:
            async with client(hub, protocol=3) as c:
                # 1) 承認の質問に答えない
                await c.send(submit_msg("o-1"))
                await c.next("question")
                res = await c.next("result", timeout=5)
                assert res["status"] == "cancelled" and "答え" in res["summary"]
                await c.send({"type": "ack", "task_id": "o-1"})
                # 2) 実行中の権限の質問に答えない
                await c.send(submit_msg("o-2"))
                q = await c.next("question")
                await c.send({"type": "answer", "task_id": "o-2", "question_id": q["question_id"], "option_id": "allow"})
                await c.next(lambda m: m["type"] == "question" and m["kind"] == "permission")
                res = await c.next(lambda m: m["type"] == "result" and m["task_id"] == "o-2", timeout=5)
                assert res["status"] == "cancelled"
                assert "o-2" not in hub.tasks.live
    run(body())


def test_revise_after_process_closed_uses_new_session_with_summary(data_dir, repo):
    """レビュー待ちのあいだにプロセスが閉じても、差し戻しは要約を渡した新しいセッションで続く。"""
    turns = [{**FAST, "final": "最初の成果: {prompt}"}, {**FAST, "final": "続き({turn}): {prompt}"}]

    async def body():
        async with running_hub(data_dir, idle_close_sec=0.2, **cfg(repo, turns, agent_extra={
                "capabilities": {"resume": False}})) as hub:
            async with client(hub, protocol=3) as c:
                await c.send(submit_msg("n-1", "元の依頼"))
                q = await c.next("question")
                await c.send({"type": "answer", "task_id": "n-1", "question_id": q["question_id"], "option_id": "allow"})
                await c.next("result_ready")
                await wait_for(lambda: not hub.tasks.live["n-1"].adapter.alive)
                await c.send({"type": "review", "task_id": "n-1", "decision": "revise", "text": "ここを直して"})
                rr = await c.next(lambda m: m["type"] == "result_ready" and m["round"] == 2)
                # 新しいセッションには、元の依頼・前回の要約・指示がまとめて渡る
                assert "元の依頼" in rr["summary"] and "最初の成果" in rr["summary"] and "ここを直して" in rr["summary"]
                kinds = [(e["kind"], e["text"]) for e in hub.tasks.history("n-1")["entries"]]
                assert any(k == "system" and "新しいセッション" in t for k, t in kinds)
    run(body())


def test_revise_after_process_closed_resumes_session(data_dir, repo):
    turns = [{**FAST, "final": "1回目"}, {**FAST, "final": "再開して2回目({turn})"}]

    async def body():
        async with running_hub(data_dir, idle_close_sec=0.2, **cfg(repo, turns)) as hub:
            async with client(hub, protocol=3) as c:
                await c.send(submit_msg("s-1"))
                q = await c.next("question")
                await c.send({"type": "answer", "task_id": "s-1", "question_id": q["question_id"], "option_id": "allow"})
                await c.next("result_ready")
                await wait_for(lambda: not hub.tasks.live["s-1"].adapter.alive)
                await c.send({"type": "review", "task_id": "s-1", "decision": "revise", "text": "直して"})
                rr = await c.next(lambda m: m["type"] == "result_ready" and m["round"] == 2)
                assert "再開して2回目" in rr["summary"]
                kinds = [e["text"] for e in hub.tasks.history("s-1")["entries"] if e["kind"] == "system"]
                assert any("再開" in t for t in kinds), kinds
    run(body())


def test_resume_failure_falls_back_to_new_session(data_dir, repo):
    turns = [{**FAST, "final": "1回目"}, {**FAST, "final": "新しく続き: {prompt}"}]

    async def body():
        async with running_hub(data_dir, idle_close_sec=0.2, **cfg(repo, turns, agent_extra={
                "scenario": {"turns": turns, "resume_fail": True}})) as hub:
            async with client(hub, protocol=3) as c:
                await c.send(submit_msg("f-1", "元の依頼"))
                q = await c.next("question")
                await c.send({"type": "answer", "task_id": "f-1", "question_id": q["question_id"], "option_id": "allow"})
                await c.next("result_ready")
                await wait_for(lambda: not hub.tasks.live["f-1"].adapter.alive)
                await c.send({"type": "review", "task_id": "f-1", "decision": "revise", "text": "直して"})
                rr = await c.next(lambda m: m["type"] == "result_ready" and m["round"] == 2)
                assert "元の依頼" in rr["summary"]
                msgs = [e["text"] for e in hub.tasks.history("f-1")["entries"] if e["kind"] == "system"]
                assert any("再開できなかった" in t for t in msgs), msgs
    run(body())


def test_revise_while_process_alive_uses_same_session(data_dir, repo):
    turns = [{**FAST, "final": "1回目"}, {**FAST, "final": "同じセッション({turn})"}]

    async def body():
        async with running_hub(data_dir, **cfg(repo, turns)) as hub:
            async with client(hub, protocol=3) as c:
                await c.send(submit_msg("a-1"))
                q = await c.next("question")
                await c.send({"type": "answer", "task_id": "a-1", "question_id": q["question_id"], "option_id": "allow"})
                await c.next("result_ready")
                assert hub.tasks.live["a-1"].adapter.alive
                await c.send({"type": "review", "task_id": "a-1", "decision": "revise", "text": "直して"})
                rr = await c.next(lambda m: m["type"] == "result_ready" and m["round"] == 2)
                assert "同じセッション(1)" in rr["summary"]
    run(body())


def test_review_validation_and_cancel_during_review(data_dir, repo):
    turns = [{**FAST, "final": "ok"}]

    async def body():
        async with running_hub(data_dir, **cfg(repo, turns)) as hub:
            async with client(hub, protocol=3) as c:
                await c.send({"type": "review", "task_id": "none", "decision": "approve"})
                assert (await c.next("error"))["type"] == "error"
                await c.send(submit_msg("w-1"))
                q = await c.next("question")
                await c.send({"type": "review", "task_id": "w-1", "decision": "approve"})
                assert "レビュー待ち" in (await c.next("error"))["message"]
                await c.send({"type": "answer", "task_id": "w-1", "question_id": q["question_id"], "option_id": "allow"})
                await c.next("result_ready")
                await c.send({"type": "review", "task_id": "w-1", "decision": "revise", "text": " "})
                assert "text" in (await c.next("error"))["message"]
                await c.send({"type": "review", "task_id": "w-1", "decision": "maybe"})
                assert (await c.next("error"))["type"] == "error"
                await c.send({"type": "cancel", "task_id": "w-1"})
                res = await c.next("result")
                assert res["status"] == "cancelled"
                assert "w-1" not in hub.tasks.live
    run(body())


def test_deny_approval_fails_task(data_dir, repo):
    async def body():
        async with running_hub(data_dir, **cfg(repo, [FAST])) as hub:
            async with client(hub, protocol=3) as c:
                await c.send(submit_msg("x-1"))
                q = await c.next("question")
                await c.send({"type": "answer", "task_id": "x-1", "question_id": q["question_id"], "option_id": "deny"})
                res = await c.next("result")
                assert res["status"] == "failure" and "却下" in res["summary"]
                assert not c.of("started")
                # worktree は作られていない
                assert not (hub.cfg.worktrees_dir / "x-1").exists()
    run(body())


def test_one_open_task_per_heroine(data_dir, repo):
    async def body():
        async with running_hub(data_dir, **cfg(repo, [FAST])) as hub:
            async with client(hub, protocol=3) as c:
                await c.send(submit_msg("h-1"))
                await c.next("question")
                await c.send(submit_msg("h-2"))
                assert "ほかの委託" in (await c.next("error"))["message"]
                await c.send(submit_msg("h-3", agent="codex", prompt="別の担当"))
                assert (await c.next("question"))["task_id"] == "h-3"
    run(body())


def test_acceptance_result_attached_and_task_not_failed(data_dir, repo):
    turns = [{**FAST, "final": "終わり"}]
    ok_cmd = "echo accept-ok"
    ng_cmd = f'"{sys.executable}" -c "import sys; print(\'accept-ng\'); sys.exit(3)"'  # sh と cmd.exe の両方で通る

    async def body():
        for task_id, cmd, ok in (("v-ok", ok_cmd, True), ("v-ng", ng_cmd, False)):
            raw = cfg(repo, turns)
            raw["projects"]["p1"]["acceptance"] = cmd
            (data_dir / task_id).mkdir()
            async with running_hub(data_dir / task_id, **raw) as hub:
                async with client(hub, protocol=3) as c:
                    await c.send(submit_msg(task_id))
                    q = await c.next("question")
                    await c.send({"type": "answer", "task_id": task_id, "question_id": q["question_id"], "option_id": "allow"})
                    rr = await c.next("result_ready")
                    assert rr["acceptance"]["ok"] is ok
                    assert ("accept-ok" if ok else "accept-ng") in rr["acceptance"]["tail"]
                    # 受け入れが落ちてもタスクは失敗にならず、判断はプレイヤーに任せる
                    assert hub.tasks.snapshot()["tasks"][0]["status"] == "awaiting_review"
    run(body())


def test_agent_error_and_failure_turn(data_dir, repo):
    async def body():
        async with running_hub(data_dir, **cfg(repo, [{**FAST, "error": "APIが使えません"}])) as hub:
            async with client(hub, protocol=3) as c:
                await c.send(submit_msg("e-1"))
                q = await c.next("question")
                await c.send({"type": "answer", "task_id": "e-1", "question_id": q["question_id"], "option_id": "allow"})
                res = await c.next("result")
                assert res["status"] == "failure" and "APIが使えません" in res["summary"]
                h = [e["kind"] for e in hub.tasks.history("e-1")["entries"]]
                assert h[-1] == "system"
    run(body())


def test_usage_unknown_when_agent_reports_nothing(data_dir, repo):
    async def body():
        async with running_hub(data_dir, **cfg(repo, [FAST])) as hub:
            async with client(hub, protocol=3) as c:
                await c.send(submit_msg("u-1"))
                q = await c.next("question")
                await c.send({"type": "answer", "task_id": "u-1", "question_id": q["question_id"], "option_id": "allow"})
                rr = await c.next("result_ready")
                assert rr["usage"]["known"] is False and rr["usage"]["total_tokens"] == 0
    run(body())


def test_hub_restart_keeps_review_and_fails_running(data_dir, repo):
    turns = [{**FAST, "final": "ok"}]

    async def body():
        raw = cfg(repo, turns)
        async with running_hub(data_dir, **raw) as hub:
            async with client(hub, protocol=3) as c:
                await c.send(submit_msg("z-1"))
                q = await c.next("question")
                await c.send({"type": "answer", "task_id": "z-1", "question_id": q["question_id"], "option_id": "allow"})
                await c.next("result_ready")
                await c.send(submit_msg("z-2", agent="codex"))
                q2 = await c.next("question")
                assert q2["task_id"] == "z-2"
        async with running_hub(data_dir, **raw) as hub2:
            async with client(hub2, protocol=3) as c:
                by = {t["task_id"]: t for t in c.snapshot["tasks"]}
                assert by["z-1"]["status"] == "awaiting_review" and by["z-1"]["result_ready"]["summary"] == "ok"
                # 承認待ち（まだ何も起動していない）は残り、答えれば走る
                assert by["z-2"]["status"] == "waiting_input" and by["z-2"]["pending_question"]["kind"] == "approval"
                # 再起動後の差し戻しは新しいセッション（または再開）で続く
                await c.send({"type": "review", "task_id": "z-1", "decision": "revise", "text": "もう一度"})
                rr = await c.next(lambda m: m["type"] == "result_ready" and m["task_id"] == "z-1" and m["round"] == 2)
                assert rr["summary"]
                await c.send({"type": "answer", "task_id": "z-2", "question_id": by["z-2"]["pending_question"]["question_id"],
                              "option_id": "allow"})
                await c.next(lambda m: m["type"] == "result_ready" and m["task_id"] == "z-2")
    run(body())


def test_hub_restart_fails_running_task(data_dir, repo):
    """権限の確認で止まっているタスクは、Hub が（異常終了で）落ちたあと失敗として戻る。"""
    turns = [{**FAST, "permission": {"text": "どうする？"}, "final": "ok"}]

    async def body():
        raw = cfg(repo, turns)
        hub = make_hub(data_dir, **raw)
        await hub.start()
        async with client(hub, protocol=3) as c:
            await c.send(submit_msg("y-1"))
            q = await c.next("question")
            await c.send({"type": "answer", "task_id": "y-1", "question_id": q["question_id"], "option_id": "allow"})
            await c.next(lambda m: m["type"] == "question" and m["kind"] == "permission")
        await hub.stop(graceful=False)
        async with running_hub(data_dir, **raw) as hub2:
            async with client(hub2, protocol=3) as c:
                t = c.snapshot["tasks"][0]
                assert t["status"] == "failure" and "再起動" in t["summary"] and "pending_question" not in t
                kinds = [e["kind"] for e in hub2.tasks.history("y-1")["entries"]]
                assert kinds[-1] == "system"
    run(body())


def test_v2_client_sees_v2_messages_for_v3_flow(data_dir, repo):
    """v2 のクライアントは、承認・権限を approval_request / approve で扱い、v3 の新しい型は受け取らない。"""
    turns = [{**FAST, "permission": {"text": "実行してもよいですか？"}, "final": "ok"}]

    async def body():
        async with running_hub(data_dir, **cfg(repo, turns)) as hub:
            async with client(hub, protocol=2) as c2, client(hub, protocol=3) as c3:
                await c3.send(submit_msg("v2-1"))
                ar = await c2.next("approval_request")
                assert ar["task_id"] == "v2-1" and ar["request_id"]
                await c2.send({"type": "approve", "task_id": "v2-1", "request_id": ar["request_id"], "decision": "allow"})
                ar2 = await c2.next(lambda m: m["type"] == "approval_request" and m["request_id"] != ar["request_id"])
                assert "実行" in ar2["title"]
                await c2.send({"type": "approve", "task_id": "v2-1", "request_id": ar2["request_id"], "decision": "deny"})
                await c3.next("result_ready")
                await asyncio.sleep(0.2)
                for m in c2.received:
                    assert m["type"] in ("approval_request", "started", "progress", "say", "result", "snapshot", "welcome",
                                         "error"), m
                assert not c2.of("question") and not c2.of("result_ready") and not c2.of("usage")
                assert c3.of("question") and c3.of("result_ready")
    run(body())
