extends "res://tests/test_case.gd"
## Agent Hub との結合テスト。Hub（mock アダプタ）は hub/tools/run_with_hub.py が一時的に起動し、
## 環境変数 HZ_TEST_HUB_URL / HZ_TEST_HUB_TOKEN_FILE / HZ_TEST_HUB_DIR で教えてくれる（tools/check.sh 経由）。
## 環境変数が無いときは SKIP と表示して何もしない。

const MainScene := preload("res://scenes/main.tscn")
const FINISHED := ["success", "failure", "cancelled"]

var main: Node3D
var skipped := false
var hub_url := ""
var token_file := ""
var hub_dir := ""


func before_each() -> void:
	hub_url = OS.get_environment("HZ_TEST_HUB_URL")
	token_file = OS.get_environment("HZ_TEST_HUB_TOKEN_FILE")
	hub_dir = OS.get_environment("HZ_TEST_HUB_DIR")
	skipped = hub_url == ""
	if skipped:
		print("    SKIP: HZ_TEST_HUB_URL が無い（tools/check.sh か hub/tools/run_with_hub.py 経由で動かす）")
		return
	HubClient.protocol = 2   # このファイルは v2 の経路を試す（v3 の委託は test_commission.gd）
	HubClient.reconnect_min_sec = 0.2
	HubClient.reconnect_max_sec = 0.5
	GameState.set_flag("wakeup_seen", true)   # 目覚めの演出は専用のテスト（test_items.gd）で見る
	main = MainScene.instantiate()
	tree().root.add_child(main)
	await frames(2)
	HubClient.configure(hub_url, token_file)
	HubClient.start()
	await wait_until(func() -> bool: return HubClient.is_ready(), 10.0, "Hub に接続できる")


func after_each() -> void:
	if skipped:
		return
	# Hub に残したタスクを片付ける（次のテストの snapshot に混ざらないように）
	if HubClient.is_ready():
		for qid in QuestManager.get_active_quest_ids():
			QuestManager.cancel(qid)
		await seconds(0.4)
	HubClient.stop()
	if is_instance_valid(main):
		main.queue_free()
	await frames(2)


func _status(task_id: String) -> String:
	return str(AgentBridge.get_task(task_id).get("status", ""))


func _finished(task_id: String) -> bool:
	return _status(task_id) in FINISHED


func _reconnect() -> void:
	await seconds(0.3)   # ack などの送信が済むのを待つ
	HubClient.drop_connection()
	await wait_until(func() -> bool: return HubClient.is_ready(), 10.0, "再接続できる")
	await seconds(0.2)


## 承認ダイアログが開くのを待って許可する。
func _allow_when_asked(task_id: String) -> void:
	var ap: Control = main.ui.approval
	await wait_until(func() -> bool: return ap.is_open() and ap.current_task_id() == task_id, 10.0, "承認ダイアログが開く")
	check(ap.allow(), "許可を送れる")


func _hub_restart_sim() -> void:
	## ゲームの再起動の模擬：メモリ上の進行状況を捨て、セーブを読み直す（Hub のタスクはそのまま）。
	HubClient.stop()
	AgentBridge.forget_all()
	QuestManager.forget_all()
	QuestManager.clear_hub_quests()
	GameState.load_game()


func test_welcome_registers_hub_quests() -> void:
	if skipped:
		return
	var ids: Array = QuestManager.task_quests.map(func(q: Dictionary) -> String: return q.id)
	for id in ["hub:hub_quick", "hub:hub_approve", "hub:hub_slow", "q_street_lamp", "q_board_mojibake"]:
		check(id in ids, "一覧に %s がある" % id)
	var q := QuestManager.get_quest("hub:hub_approve")
	check_eq(q.get("source"), "hub", "Hub のクエストと分かる")
	check_eq(int(q.rewards.exp), 30, "報酬は Hub の定義")
	check_eq(q.get("agent_name"), "確認つきモック", "担当エージェントの表示名")
	check_eq(QuestManager.can_accept("hub:hub_quick"), "", "接続中なら受注できる")
	var board: Control = main.ui.quest_board
	board.open()
	var listed: Array = board.get_listed_quest_ids()
	check(not ("hub:hub_quick" in listed) and not ("q_street_lamp" in listed) and "commission" in listed, "掲示板には新しい3タイプだけが並び、Hub のクエストは並ばない: %s" % str(listed))
	board.close_board()
	check("接続中" in main.ui.hud.get_hub_text(), "HUD に Hub の状態: %s" % main.ui.hud.get_hub_text())


func test_quick_task_rewards_once_and_is_acked() -> void:
	if skipped:
		return
	var id := QuestManager.accept("hub:hub_quick")
	check(id != "", "受注できる")
	check(not main.ui.approval.is_open(), "確認の要らない依頼では承認ダイアログは出ない")
	await wait_until(func() -> bool: return _finished(id), 15.0, "Hub のタスクが終わる")
	check_eq(_status(id), "success", "成功")
	check_eq(GameState.exp, 30, "EXP")
	check_eq(GameState.gold, 7, "ゴールド")
	check(GameState.has_rewarded(id), "付与済みとして記録される")
	await _reconnect()
	check_eq(HubClient.last_snapshot.size(), 0, "ack 済みなので Hub の snapshot に残らない")
	check_eq(GameState.gold, 7, "再接続しても報酬は増えない")


func test_approval_dialog_then_allow_and_npc_waits() -> void:
	if skipped:
		return
	await SceneRouter.change_area("town", "from_home")
	var kohaku: CharacterBody3D = SceneRouter.current_area.get_worker("kohaku")
	var ap: Control = main.ui.approval
	var id := QuestManager.accept("hub:hub_approve")
	await wait_until(func() -> bool: return ap.is_open(), 10.0, "承認ダイアログが開く")
	var text: String = ap.detail_text()
	check("mock_approve" in text, "エージェントが出る")
	check("README の誤字を直してください。" in text, "プロンプトが出る")
	check("確認つきモック" in text or "確認" in text, "タイトルが出る: %s" % text.left(60))
	check(AgentBridge.is_awaiting_approval(id), "承認待ち")
	check_eq(kohaku.state_name(), "IDLE", "承認されるまで担当 NPC は作業机へ行かない")
	await wait_until(func() -> bool: return "確認待ち" in kohaku.get_bubble_text(), 5.0, "NPC の吹き出しに確認待ち")
	check(kohaku.is_waiting_start(), "NPC は待っている")
	check(EventBus.is_modal_open(), "ダイアログはモーダル")
	check(ap.allow(), "許可を送れる")
	check(not ap.is_open(), "送ったら閉じる")
	await wait_until(func() -> bool: return _finished(id), 15.0, "終わる")
	check_eq(_status(id), "success", "成功")
	check_eq(GameState.gold, 7, "報酬")
	check(not kohaku.is_waiting_start(), "待ち状態は解ける")


func test_approval_deny_gives_no_reward() -> void:
	if skipped:
		return
	var ap: Control = main.ui.approval
	var id := QuestManager.accept("hub:hub_approve")
	await wait_until(func() -> bool: return ap.is_open(), 10.0, "承認ダイアログが開く")
	check(ap.deny(), "却下を送れる")
	await wait_until(func() -> bool: return _finished(id), 10.0, "却下で終わる")
	check_eq(_status(id), "failure", "失敗")
	check("却下" in str(AgentBridge.get_task(id).summary), "却下の理由: %s" % AgentBridge.get_task(id).summary)
	check_eq(GameState.gold, 0, "報酬なし")
	check_eq(GameState.exp, 0, "報酬なし(EXP)")
	check_eq(QuestManager.can_accept("hub:hub_approve"), "", "再受注できる")
	await _reconnect()
	check_eq(HubClient.last_snapshot.size(), 0, "失敗の result も ack される")


func test_cancel_running_hub_task() -> void:
	if skipped:
		return
	var id := QuestManager.accept("hub:hub_slow")
	await _allow_when_asked(id)
	await wait_until(func() -> bool: return _status(id) == "running", 10.0, "動き出す")
	check(QuestManager.cancel("hub:hub_slow"), "取り消せる")
	check_eq(_status(id), "cancelled", "取り消しになる")
	check_eq(GameState.gold, 0, "報酬なし")
	await _reconnect()
	check_eq(HubClient.last_snapshot.size(), 0, "Hub 側も取り消されて ack 済み")
	check_eq(GameState.gold, 0, "再接続しても報酬なし")


func test_interrupt_goes_through_hub() -> void:
	if skipped:
		return
	var id := QuestManager.accept("hub:hub_slow")
	await _allow_when_asked(id)
	await wait_until(func() -> bool: return _status(id) == "running", 10.0, "動き出す")
	var said: Array[String] = []
	AgentBridge.task_said.connect(func(_i: String, t: String) -> void: said.append(t))
	check(AgentBridge.interrupt(id, "屋根もお願い"), "割り込みを送れる")
	await wait_until(func() -> bool: return said.any(func(t: String) -> bool: return "屋根もお願い" in t), 10.0, "返答が来る")


func test_disconnect_while_running_rewards_exactly_once() -> void:
	if skipped:
		return
	var id := QuestManager.accept("hub:hub_slow")
	await _allow_when_asked(id)
	await wait_until(func() -> bool: return _status(id) == "running", 10.0, "動き出す")
	# 切断したまま Hub で終わらせる
	HubClient.stop()
	check(AgentBridge.is_running(id), "切断してもゲーム側ではタスクは進行中のまま")
	await seconds(3.4)
	check_eq(GameState.gold, 0, "切断中は報酬は入らない")
	HubClient.start()
	await wait_until(func() -> bool: return _finished(id), 10.0, "再接続の snapshot で結果が届く")
	check_eq(_status(id), "success", "成功")
	check_eq(GameState.gold, 7, "報酬はちょうど1回")
	check_eq(GameState.exp, 30, "EXP もちょうど1回")
	check_eq(GameState.rewarded_tasks.size(), 1, "付与済みは1件")
	await _reconnect()
	await _reconnect()
	check_eq(GameState.gold, 7, "さらに再接続しても増えない")
	check_eq(HubClient.last_snapshot.size(), 0, "ack 済み")


func test_reconnect_quickly_keeps_running_task() -> void:
	if skipped:
		return
	var id := QuestManager.accept("hub:hub_slow")
	await _allow_when_asked(id)
	await wait_until(func() -> bool: return _status(id) == "running", 10.0, "動き出す")
	HubClient.drop_connection()
	await wait_until(func() -> bool: return HubClient.is_ready(), 10.0, "再接続")
	check(AgentBridge.is_running(id) or _status(id) == "success", "タスクは続いている")
	await wait_until(func() -> bool: return _finished(id), 15.0, "終わる")
	check_eq(_status(id), "success", "成功")
	check_eq(GameState.gold, 7, "報酬は1回")


func test_game_restart_while_running_adopts_task() -> void:
	if skipped:
		return
	var id := QuestManager.accept("hub:hub_slow")
	await _allow_when_asked(id)
	await wait_until(func() -> bool: return _status(id) == "running", 10.0, "動き出す")
	GameState.save_game()
	_hub_restart_sim()
	check(not QuestManager.is_active("hub:hub_slow"), "再起動直後はゲームは何も知らない")
	HubClient.start()
	await wait_until(func() -> bool: return HubClient.is_ready(), 10.0, "再接続")
	check(QuestManager.is_active("hub:hub_slow"), "Hub のタスクを引き継ぐ（正は Hub）")
	var again := QuestManager.get_task_id("hub:hub_slow")
	check_eq(again, id, "同じ task_id")
	await wait_until(func() -> bool: return _finished(id), 15.0, "終わる")
	check_eq(_status(id), "success", "成功")
	check_eq(GameState.gold, 7, "報酬は1回")


func test_game_restart_after_reward_does_not_double_grant() -> void:
	if skipped:
		return
	HubClient.suppress_ack = true   # ack が届く前にゲームが落ちた状況
	var id := QuestManager.accept("hub:hub_quick")
	await wait_until(func() -> bool: return _finished(id), 15.0, "終わる")
	check_eq(GameState.gold, 7, "報酬を1回付与")
	check(GameState.save_game(), "セーブされている")
	_hub_restart_sim()
	check_eq(GameState.gold, 7, "セーブから戻る")
	check(GameState.has_rewarded(id), "付与済み id がセーブにある")
	HubClient.suppress_ack = false
	HubClient.start()
	await wait_until(func() -> bool: return HubClient.is_ready(), 10.0, "再接続")
	await seconds(0.5)
	check_eq(GameState.gold, 7, "Hub が result を再送しても二重に付与しない")
	check_eq(GameState.exp, 30, "EXP も同じ")
	check_eq(GameState.rewarded_tasks.size(), 1, "付与済みは1件のまま")
	await _reconnect()
	check_eq(HubClient.last_snapshot.size(), 0, "今度は ack された")


func test_pending_approval_comes_back_after_restart() -> void:
	if skipped:
		return
	var ap: Control = main.ui.approval
	var id := QuestManager.accept("hub:hub_approve")
	await wait_until(func() -> bool: return ap.is_open(), 10.0, "承認ダイアログが開く")
	GameState.save_game()
	_hub_restart_sim()
	check(not ap.is_open(), "再起動でダイアログは消える")
	HubClient.start()
	await wait_until(func() -> bool: return ap.is_open(), 10.0, "snapshot の承認待ちがもう一度出る")
	check("README の誤字を直してください。" in ap.detail_text(), "同じ内容")
	check_eq(ap.current_task_id(), id, "同じタスク")
	check(ap.deny(), "却下する")


func test_approval_waits_behind_other_modal() -> void:
	if skipped:
		return
	var ap: Control = main.ui.approval
	var other := Node.new()
	EventBus.push_modal(other)
	var id := QuestManager.accept("hub:hub_approve")
	await wait_until(func() -> bool: return AgentBridge.is_awaiting_approval(id), 10.0, "承認待ちになる")
	await seconds(0.4)
	check(not ap.is_open(), "ほかのモーダルが開いているあいだは出ない")
	check_eq(ap.pending_count(), 1, "順番待ちに入っている")
	EventBus.pop_modal(other)
	other.free()
	await wait_until(func() -> bool: return ap.is_open(), 5.0, "モーダルが閉じたら出る")
	check(ap.deny(), "却下する")


func test_wrong_token_is_auth_failed_and_game_keeps_running() -> void:
	if skipped:
		return
	var bad := hub_dir + "/wrong_token"
	var f := FileAccess.open(bad, FileAccess.WRITE)
	f.store_string("これは違う token")
	f.close()
	HubClient.configure(hub_url, bad)
	await wait_until(func() -> bool: return HubClient.state == HubClient.State.AUTH_FAILED, 10.0, "認証失敗になる")
	check("認証失敗" in main.ui.hud.get_hub_text(), "HUD に認証失敗: %s" % main.ui.hud.get_hub_text())
	check(QuestManager.can_accept("hub:hub_quick") != "", "Hub のクエストは受注できない: %s" % QuestManager.can_accept("hub:hub_quick"))
	check_eq(QuestManager.accept("hub:hub_quick"), "", "受注は失敗する")
	# ゲームは動き続ける：組み込みのクエストは最後まで遊べる
	AgentBridge.backend_override = "mock"
	AgentBridge.step_seconds_override = 0.05
	var id := QuestManager.accept("q_warehouse_count")
	check(id != "", "組み込みのクエストは受注できる")
	await wait_until(func() -> bool: return _finished(id), 10.0, "終わる")
	check_eq(GameState.gold, 20, "報酬が入る")
	check_eq(HubClient.state, HubClient.State.AUTH_FAILED, "認証失敗のまま")
	# 正しい token に直せば復帰する
	HubClient.configure(hub_url, token_file)
	await wait_until(func() -> bool: return HubClient.is_ready(), 10.0, "token を直したら復帰する")


func test_no_hub_game_still_works() -> void:
	if skipped:
		return
	# 一度つながったあとで Hub が消えた：一覧には残るが受注できない
	HubClient.configure("ws://127.0.0.1:1", token_file)
	await wait_until(func() -> bool: return HubClient.state == HubClient.State.DISCONNECTED, 10.0, "未接続になる")
	await seconds(0.5)
	check(HubClient.state != HubClient.State.CONNECTED, "つながらない")
	check_eq(main.ui.hud.get_hub_text(), HubClient.status_text(), "HUD に Hub の状態が出ている")
	check("未接続" in HubClient.state_text(HubClient.State.DISCONNECTED), "未接続の表示")
	check("Hub：接続中" != main.ui.hud.get_hub_text(), "接続中とは出ない: %s" % main.ui.hud.get_hub_text())
	check("hub:hub_quick" in QuestManager.task_quests.map(func(q: Dictionary) -> String: return q.id), "最後に受け取った一覧は残る")
	check(QuestManager.can_accept("hub:hub_quick") != "", "でも受注できない（理由つき）")
	check_eq(QuestManager.accept("hub:hub_quick"), "", "受注は失敗する")
	# 最初から Hub が無い：Hub のクエストは一覧に出ない
	QuestManager.clear_hub_quests()
	check(not ("hub:hub_quick" in QuestManager.task_quests.map(func(q: Dictionary) -> String: return q.id)), "Hub のクエストは出ない")
	check(QuestManager.can_accept("hub:hub_quick") != "", "受注できない")
	check_eq(QuestManager.accept("hub:hub_quick"), "", "受注は失敗する")
	# 組み込みのクエストは全部遊べる
	AgentBridge.backend_override = "mock"
	AgentBridge.step_seconds_override = 0.05
	for qid in ["q_street_lamp", "q_board_mojibake", "q_warehouse_count"]:
		var id := QuestManager.accept(qid)
		check(id != "", "%s を受注できる" % qid)
		await wait_until(func() -> bool: return _finished(id), 10.0, "%s が終わる" % qid)
		check_eq(_status(id), "success", "%s が成功" % qid)
	check_eq(GameState.gold, 100, "報酬の合計")
