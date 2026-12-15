extends "res://tests/test_case.gd"
## クエスト受注 → AgentBridge → 報酬。

var finished: Array = []


func before_each() -> void:
	finished.clear()
	QuestManager.quest_finished.connect(_on_finished)


func after_each() -> void:
	QuestManager.quest_finished.disconnect(_on_finished)
	var q := QuestManager.get_quest("q_warehouse_count")
	(q.params as Dictionary).erase("fail")


func _on_finished(qid: String, status: String, summary: String, rewards: Dictionary) -> void:
	finished.append([qid, status, summary, rewards])


func _done(qid: String) -> bool:
	return finished.any(func(f: Array) -> bool: return f[0] == qid)


func test_quests_loaded() -> void:
	check(QuestManager.task_quests.size() >= 3, "data/quests.json を読める")
	for q in QuestManager.task_quests:
		for key in ["id", "title", "description", "agent_id", "worker_npc", "rewards", "params"]:
			check(q.has(key), "%s に %s がある" % [q.get("id"), key])
		check(AgentBridge.agents.has(str(q.agent_id)), "%s の agent_id が agents.json にある" % q.id)


func test_accept_with_mock_backend_grants_rewards() -> void:
	AgentBridge.backend_override = "mock"
	AgentBridge.step_seconds_override = 0.05
	var task_id := QuestManager.accept("q_street_lamp")
	check(task_id != "", "受注できる")
	check(QuestManager.is_active("q_street_lamp"), "進行中になる")
	check_eq(AgentBridge.get_task(task_id).backend, "mock", "mock バックエンドで動く")
	await wait_until(func() -> bool: return _done("q_street_lamp"), 10.0, "完了する")
	check_eq(finished[0][1], "success", "成功")
	check_eq(GameState.level, 2, "120 EXP で Lv2")
	check_eq(GameState.exp, 20, "繰り越し 20")
	check_eq(GameState.gold, 50, "50 G")
	check_eq(QuestManager.completed_count("q_street_lamp"), 1, "達成回数")
	check(not QuestManager.is_active("q_street_lamp"), "進行中ではなくなる")
	var saved := read_save(GameState.save_path)
	check_eq(int(saved.get("gold", -1)), 50, "オートセーブされている")


func test_accept_with_process_backend_grants_rewards() -> void:
	AgentBridge.fast_mode = true
	var task_id := QuestManager.accept("q_board_mojibake")
	check(task_id != "", "受注できる")
	check_eq(AgentBridge.get_task(task_id).backend, "process", "既定は process バックエンド")
	check(AgentBridge.get_task_pid(task_id) > 0, "tools/mock_agent.py が起動している")
	await wait_until(func() -> bool: return _done("q_board_mojibake"), 20.0, "完了する")
	check_eq(finished[0][1], "success", "成功")
	check_eq(GameState.exp, 80, "EXP +80")
	check_eq(GameState.gold, 30, "30 G")


func test_worker_busy_blocks_second_quest() -> void:
	AgentBridge.backend_override = "mock"
	AgentBridge.step_seconds_override = 1.0
	check(QuestManager.accept("q_board_mojibake") != "", "コハクに1つ目を依頼")
	check(QuestManager.can_accept("q_warehouse_count") != "", "同じ担当の2つ目は受けられない")
	check_eq(QuestManager.accept("q_warehouse_count"), "", "受注は失敗")
	check(QuestManager.accept("q_board_mojibake") == "", "進行中のクエストは重ねて受けられない")
	check(QuestManager.accept("q_street_lamp") != "", "別の担当（ソラ）には依頼できる")
	check(QuestManager.cancel("q_board_mojibake"), "中止できる")
	await wait_until(func() -> bool: return _done("q_board_mojibake"), 3.0, "中止が届く")
	check_eq(finished[0][1], "cancelled", "取り消し扱い")
	check_eq(QuestManager.can_accept("q_warehouse_count"), "", "コハクが空いたので受けられる")


func test_failure_gives_no_reward_and_can_reaccept() -> void:
	AgentBridge.step_seconds_override = 0.05
	(QuestManager.get_quest("q_warehouse_count").params as Dictionary)["fail"] = true
	QuestManager.accept("q_warehouse_count")
	await wait_until(func() -> bool: return _done("q_warehouse_count"), 10.0, "終わる")
	check_eq(finished[0][1], "failure", "失敗")
	check_eq(GameState.exp, 0, "報酬なし（EXP）")
	check_eq(GameState.gold, 0, "報酬なし（G）")
	check_eq(QuestManager.can_accept("q_warehouse_count"), "", "再受注できる")
	(QuestManager.get_quest("q_warehouse_count").params as Dictionary).erase("fail")
	QuestManager.accept("q_warehouse_count")
	await wait_until(func() -> bool: return finished.size() >= 2, 10.0, "2回目が終わる")
	check_eq(finished[1][1], "success", "2回目は成功")
	check_eq(GameState.gold, 20, "報酬が入る")
