extends Node
## ヘッドレステストランナー。失敗が1件でもあれば exit 1。
##   godot --headless --path . res://tests/run_tests.tscn [-- --only=test_xxx]

const TEST_FILES := [
	"res://tests/test_game_state.gd",
	"res://tests/test_agent_bridge.gd",
	"res://tests/test_quest_flow.gd",
	"res://tests/test_physics_walk.gd",
	"res://tests/test_e2e_main.gd",
	"res://tests/test_items.gd",
	"res://tests/test_hub.gd",
	"res://tests/test_world.gd",
	"res://tests/test_quests.gd",
	"res://tests/test_commission.gd",
	"res://tests/test_visual.gd",
]
const TEST_SAVE := "user://test_save.json"
const TEST_TIMEOUT_SEC := 90.0

var passed := 0
var failed_names: Array[String] = []
var _current := ""
var _current_failed := false
var _started_at := 0


func _ready() -> void:
	_run.call_deferred()


func report_failure(msg: String) -> void:
	_current_failed = true
	print("    ✗ ", msg)


func _process(_delta: float) -> void:
	if _current != "" and Time.get_ticks_msec() - _started_at > int(TEST_TIMEOUT_SEC * 1000.0):
		print("    ✗ テストがタイムアウトしました: ", _current)
		failed_names.append(_current + " (timeout)")
		_finish()


func _run() -> void:
	var only := ""
	for a in OS.get_cmdline_user_args():
		if a.begins_with("--only="):
			only = a.substr(7)
	GameState.save_path = TEST_SAVE
	GameState.new_game()
	HubClient.stop()   # 既存のテストは Hub なしで動かす。Hub のテスト（test_hub.gd）が自分でつなぐ
	SceneRouter.fade_time = 0.05
	for path in TEST_FILES:
		var script: GDScript = load(path)
		if script == null:
			failed_names.append(path + " (load)")
			continue
		print("== ", path.get_file())
		for m in script.get_script_method_list():
			var mname: String = m.name
			if not mname.begins_with("test_"):
				continue
			if only != "" and not (only in mname or only in path):
				continue
			var t: RefCounted = script.new()
			t.runner = self
			_current = "%s::%s" % [path.get_file(), mname]
			_current_failed = false
			_started_at = Time.get_ticks_msec()
			_reset_world()
			await t.before_each()
			await t.call(mname)
			await t.after_each()
			_reset_world()
			var ms := Time.get_ticks_msec() - _started_at
			if _current_failed or t.failed:
				failed_names.append(_current)
				print("  FAIL ", mname, " (%d ms)" % ms)
			else:
				passed += 1
				print("  ok   ", mname, " (%d ms)" % ms)
			_current = ""
	_finish()


func _reset_world() -> void:
	QuestManager.reset()
	AgentBridge.shutdown_all()
	AgentBridge.clear_finished()
	AgentBridge.fast_mode = false
	AgentBridge.step_seconds_override = -1.0
	AgentBridge.backend_override = ""
	EventBus.clear_modals()
	HubClient.suppress_ack = false
	HubClient.protocol = 3
	Commission.reset()
	NpcDirector.enabled = false
	NpcDirector.auto_advance = true
	NpcDirector.auto_finish = true
	NpcDirector.time_scale = 1.0
	QuestManager.load_templates()
	QuestManager.load_fixtures()   # タスク連動の従来クエスト（掲示板には出ない）
	QuestManager.seed_random(12345)
	QuestManager.clear_hub_quests()
	for a in ["move_forward", "move_back", "move_left", "move_right"]:
		Input.action_release(a)
	GameState.save_path = TEST_SAVE
	GameState.new_game()


func _finish() -> void:
	set_process(false)
	HubClient.stop()
	_current = ""
	_reset_world()
	GameState.delete_save()
	print("")
	if failed_names.is_empty():
		print("ALL TESTS PASSED (%d)" % passed)
	else:
		print("TESTS FAILED: %d failed, %d passed" % [failed_names.size(), passed])
		for n in failed_names:
			print("  - ", n)
	await get_tree().process_frame
	get_tree().quit(0 if failed_names.is_empty() else 1)
