extends "res://tests/test_case.gd"
## AgentBridge：プロトコルの解釈、mock / process バックエンド、割り込み、キャンセル、壊れた行。

var events: Array = []   # [kind, task_id, ...]


func before_each() -> void:
	events.clear()
	AgentBridge.task_started.connect(_on_started)
	AgentBridge.task_progress.connect(_on_progress)
	AgentBridge.task_said.connect(_on_said)
	AgentBridge.task_finished.connect(_on_finished)


func after_each() -> void:
	AgentBridge.task_started.disconnect(_on_started)
	AgentBridge.task_progress.disconnect(_on_progress)
	AgentBridge.task_said.disconnect(_on_said)
	AgentBridge.task_finished.disconnect(_on_finished)
	AgentBridge.agents.erase("broken_cmd")


func _on_started(id: String, agent: String) -> void:
	events.append(["started", id, agent])


func _on_progress(id: String, pct: float, step: String) -> void:
	events.append(["progress", id, pct, step])


func _on_said(id: String, text: String) -> void:
	events.append(["say", id, text])


func _on_finished(id: String, status: String, summary: String) -> void:
	events.append(["finished", id, status, summary])


func _of(kind: String, id: String) -> Array:
	return events.filter(func(e: Array) -> bool: return e[0] == kind and e[1] == id)


func _finished(id: String) -> bool:
	return not _of("finished", id).is_empty()


func _status(id: String) -> String:
	var f := _of("finished", id)
	return str(f[0][2]) if not f.is_empty() else ""


# ---------------------------------------------------------------- 解釈

func test_parse_line_rejects_broken_lines() -> void:
	check_eq(AgentBridge.parse_line("this is not json {"), {}, "JSON でない行")
	check_eq(AgentBridge.parse_line("[1, 2, 3]"), {}, "配列の行")
	check_eq(AgentBridge.parse_line('{"no_type": true}'), {}, "type の無い行")
	check_eq(AgentBridge.parse_line('{"type": 5}'), {}, "type が文字列でない行")
	check_eq(AgentBridge.parse_line(""), {}, "空行")
	check_eq(AgentBridge.parse_line('{"type": "say", "text": "途中で切れた'), {}, "途中で切れた行")
	var ok := AgentBridge.parse_line('{"type":"say","task_id":"t","text":"やあ"}')
	check_eq(ok.get("text"), "やあ", "正しい行は辞書になる")


# ---------------------------------------------------------------- mock バックエンド

func test_mock_backend_runs_to_success() -> void:
	var id := AgentBridge.start_task("mock_inline", {"steps": [{"name": "読む", "say": "読むよ"}, {"name": "書く", "say": "書くよ"}]}, {}, {"step_seconds": 0.05})
	check(id != "", "タスクを開始できる")
	await wait_until(func() -> bool: return _finished(id), 5.0, "mock タスクが終わる")
	check_eq(_status(id), "success", "成功する")
	check(not _of("started", id).is_empty(), "started が届く")
	var says := _of("say", id).map(func(e: Array) -> String: return e[2])
	check("読むよ" in says and "書くよ" in says, "ステップの say が届く: %s" % str(says))
	var pcts := _of("progress", id).map(func(e: Array) -> float: return e[2])
	check(pcts.size() >= 2, "progress が複数届く")
	var sorted := pcts.duplicate()
	sorted.sort()
	check_eq(pcts, sorted, "進捗は増えていく")
	check_eq(float(AgentBridge.get_task(id).pct), 100.0, "最後は 100%")
	check_eq(AgentBridge.get_task_pid(id), -1, "mock はプロセスを持たない")


func test_mock_backend_interrupt_and_cancel() -> void:
	var id := AgentBridge.start_task("mock_inline", {}, {}, {"step_seconds": 0.5})
	await wait_until(func() -> bool: return not _of("started", id).is_empty(), 3.0, "started")
	check(AgentBridge.interrupt(id, "ゆっくりでいいよ"), "割り込みを送れる")
	await wait_until(func() -> bool: return _of("say", id).any(func(e: Array) -> bool: return "ゆっくりでいいよ" in e[2]), 3.0, "割り込みへの返答")
	check(AgentBridge.cancel(id), "キャンセルできる")
	check_eq(_status(id), "cancelled", "キャンセル扱い")
	check(not AgentBridge.interrupt(id, "まだいる？"), "終わったタスクには送れない")


func test_broken_and_unknown_lines_do_not_stop_the_task() -> void:
	var before := AgentBridge.bad_line_count
	var id := AgentBridge.start_task("mock_inline", {}, {}, {"step_seconds": 0.1})
	await wait_until(func() -> bool: return not _of("started", id).is_empty(), 3.0, "started")
	# バックエンドの出力経路に直接、壊れた行・知らない type・型違いを流し込む
	for line in ["garbage", "{", "[]", "null", '{"type":"telemetry","cpu":3}', '{"type":"progress","pct":"たくさん"}', '{"type":"say","task_id":"other-task","text":"よそ"}', '{"type":"result"']:
		AgentBridge._on_line(line, id)
	check(AgentBridge.is_running(id), "壊れた行のあとも動いている")
	check(AgentBridge.bad_line_count >= before + 4, "壊れた行を数えている")
	check(_of("say", id).all(func(e: Array) -> bool: return e[2] != "よそ"), "別タスク宛ての say は無視")
	await wait_until(func() -> bool: return _finished(id), 5.0, "最後まで進む")
	check_eq(_status(id), "success", "成功で終わる")


# ---------------------------------------------------------------- process バックエンド

func test_process_backend_mock_agent_fast_success() -> void:
	var id := AgentBridge.start_task("mock_process", {"title": "テスト依頼"}, {}, {"fast": true})
	check(id != "", "開始できる")
	var pid := AgentBridge.get_task_pid(id)
	check(pid > 0, "外部プロセスの pid がある: %d" % pid)
	await wait_until(func() -> bool: return _finished(id), 20.0, "tools/mock_agent.py --fast が終わる")
	check_eq(_status(id), "success", "成功")
	check(not _of("started", id).is_empty(), "started を解釈")
	check(_of("progress", id).size() >= 3, "progress を解釈")
	check(not _of("say", id).is_empty(), "say を解釈")
	var f := _of("finished", id)
	check(not f.is_empty() and "テスト依頼" in str(f[0][3]), "result の summary を解釈")
	await wait_until(func() -> bool: return not pid_alive(pid), 5.0, "終了後プロセスが残らない")


func test_process_interrupt_gets_contextual_reply() -> void:
	var steps := [{"name": "下調べ", "say": ""}, {"name": "組み立て", "say": ""}]
	var id := AgentBridge.start_task("mock_process", {"steps": steps}, {}, {"step_seconds": 1.5})
	await wait_until(func() -> bool: return not _of("progress", id).is_empty(), 10.0, "progress が来る")
	var text := "屋根の上の街灯もお願い"
	check(AgentBridge.interrupt(id, text), "割り込みを送れる")
	await wait_until(func() -> bool: return _of("say", id).any(func(e: Array) -> bool: return text in e[2]), 8.0, "発言を引用した say が返る")
	var reply := ""
	for e in _of("say", id):
		if text in e[2]:
			reply = e[2]
	check("下調べ" in reply or "組み立て" in reply, "返答が今のステップ名に触れている: %s" % reply)
	AgentBridge.cancel(id)


func test_process_cancel_kills_process() -> void:
	var id := AgentBridge.start_task("mock_process", {}, {}, {"step_seconds": 5.0})
	var pid := AgentBridge.get_task_pid(id)
	await wait_until(func() -> bool: return not _of("started", id).is_empty(), 10.0, "started")
	check(pid_alive(pid), "キャンセル前は生きている")
	check(AgentBridge.cancel(id), "キャンセルできる")
	check_eq(_status(id), "cancelled", "すぐにキャンセル扱い")
	await wait_until(func() -> bool: return not pid_alive(pid), 3.0, "プロセスが終了する")
	await wait_until(func() -> bool: return not AgentBridge.has_live_backend(id), 3.0, "バックエンドが片付く")


func test_process_kill_on_shutdown() -> void:
	var id := AgentBridge.start_task("mock_process", {}, {}, {"step_seconds": 5.0})
	var pid := AgentBridge.get_task_pid(id)
	await wait_until(func() -> bool: return not _of("started", id).is_empty(), 10.0, "started")
	AgentBridge.shutdown_all()
	await wait_until(func() -> bool: return not pid_alive(pid), 3.0, "終了処理でプロセスが kill される")
	check_eq(_status(id), "cancelled", "終了処理でキャンセル扱い")


func test_process_broken_lines_do_not_crash() -> void:
	var before := AgentBridge.bad_line_count
	var id := AgentBridge.start_task("mock_process", {}, {}, {"fast": true, "extra_args": ["--emit-garbage"]})
	await wait_until(func() -> bool: return _finished(id), 20.0, "壊れた行が混ざっても最後まで進む")
	check_eq(_status(id), "success", "成功する")
	check(AgentBridge.bad_line_count >= before + 3, "壊れた行を無視して数えた（%d → %d）" % [before, AgentBridge.bad_line_count])


func test_process_exit_without_result_is_failure() -> void:
	var id := AgentBridge.start_task("mock_process", {}, {}, {"fast": true, "extra_args": ["--exit-without-result"]})
	await wait_until(func() -> bool: return _finished(id), 20.0, "終了を検知する")
	check_eq(_status(id), "failure", "result なしの終了は failure")
	check("結果を返さず" in str(_of("finished", id)[0][3]), "理由が summary に入る")


func test_process_failure_result() -> void:
	var id := AgentBridge.start_task("mock_process", {}, {}, {"fast": true, "extra_args": ["--fail"]})
	await wait_until(func() -> bool: return _finished(id), 20.0, "終わる")
	check_eq(_status(id), "failure", "failure の result")


func test_process_missing_command_is_failure() -> void:
	AgentBridge.agents["broken_cmd"] = {"id": "broken_cmd", "backend": "process", "command": "/nonexistent/agent-binary", "args": []}
	var id := AgentBridge.start_task("broken_cmd")
	check(id != "", "タスクとしては作られる")
	await wait_until(func() -> bool: return _finished(id), 5.0, "起動できないコマンドを検知する")
	check_eq(_status(id), "failure", "failure になる")


func test_falls_back_to_mock_when_python_missing() -> void:
	var saved: Variant = AgentBridge._python_ok
	AgentBridge._python_ok = false   # python3 が無い環境を模擬
	var id := AgentBridge.start_task("mock_process", {}, {}, {"step_seconds": 0.05})
	AgentBridge._python_ok = saved
	check_eq(AgentBridge.get_task(id).get("backend"), "mock", "mock バックエンドで代用する")
	await wait_until(func() -> bool: return _finished(id), 5.0, "代用でも最後まで進む")
	check_eq(_status(id), "success", "成功")
