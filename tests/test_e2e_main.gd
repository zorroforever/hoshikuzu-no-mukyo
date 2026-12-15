extends "res://tests/test_case.gd"
## main.tscn からゲーム自身の API で通しプレイ：
## 自宅 → 庭（黒猫の会話・名前入力）→ 町 → 掲示板で受注 → NPC が作業 → チャットで割り込み → 完了・報酬。

const MainScene := preload("res://scenes/main.tscn")

var main: Node3D
var shown_lines: Array[String] = []


func before_each() -> void:
	shown_lines.clear()
	GameState.set_flag("wakeup_seen", true)   # 目覚めの演出は専用のテスト（test_items.gd）で見る
	main = MainScene.instantiate()
	tree().root.add_child(main)
	main.ui.dialogue.line_shown.connect(func(_i: int, t: String) -> void: shown_lines.append(t))


func after_each() -> void:
	if is_instance_valid(main):
		main.queue_free()
	await frames(2)


## 会話を最後まで読み進める（名前入力が開いたらそこで止まる）。
func _advance_dialogue(ui: CanvasLayer, timeout_sec := 5.0) -> void:
	var deadline := Time.get_ticks_msec() + int(timeout_sec * 1000.0)
	while Time.get_ticks_msec() < deadline:
		if ui.dialogue.is_open():
			ui.dialogue.advance()
		elif not ui.name_input.is_open():
			await frames(2)
			if not ui.dialogue.is_open():
				return
		else:
			return
		await frames(1)


func test_full_flow_to_quest_complete() -> void:
	AgentBridge.step_seconds_override = 1.2   # process バックエンド（tools/mock_agent.py）を4ステップ×1.2秒で
	var ui: CanvasLayer = main.ui
	var player: CharacterBody3D = main.player

	# --- 1. 自宅2階でスポーン
	await wait_until(func() -> bool: return main.started, 5.0, "ゲーム開始")
	check_eq(SceneRouter.current_area_id, "home_interior", "自宅から")
	check(player.global_position.y > 2.4, "2階でスポーン")
	check_eq(GameState.player_name, "", "名前はまだない")

	# --- 2. 庭へ。名前が決まるまで町への道はふさがっている
	check(await SceneRouter.change_area("home_exterior", "from_home"), "庭へ移動")
	var garden: Node3D = SceneRouter.current_area
	check(not garden.is_town_road_open(), "町への道はふさがっている")
	check(not await SceneRouter.change_area("nowhere", "x"), "不明なエリアは拒否")
	garden.town_exit._on_body_entered(player)
	await frames(2)
	check_eq(SceneRouter.current_area_id, "home_exterior", "出口に触れても町へは行けない")

	# --- 3. 黒猫と会話 → 名前入力
	var cat: Node3D = garden.cat
	cat.start_conversation()
	await _advance_dialogue(ui)
	check(ui.name_input.is_open(), "会話のあと名前入力が開く")
	check(shown_lines.size() >= 3 and "やっと起きて" in shown_lines[0], "猫の導入の会話が出る")
	check(not ui.name_input.submit_text("   "), "空白だけの名前は受け付けない")
	check(ui.name_input.get_error_text() != "", "理由が表示される: %s" % ui.name_input.get_error_text())
	check(not ui.name_input.submit_text("あいうえおかきくけこさしす"), "13文字は受け付けない")
	check(ui.name_input.is_open(), "不正なら名前入力は開いたまま")
	shown_lines.clear()
	check(ui.name_input.submit_text("  ミナ  "), "名前を決定できる")
	await frames(1)
	check(ui.dialogue.is_open() and "ミナ" in ui.dialogue.current_text(), "猫が名前に反応する: %s" % ui.dialogue.current_text())
	await _advance_dialogue(ui)
	await wait_until(func() -> bool: return not cat.talking, 3.0, "会話が終わる")
	check_eq(GameState.player_name, "ミナ", "名前が設定される（前後の空白は削る）")
	check(GameState.get_flag("tutorial_done", false), "tutorial_done が立つ")
	check_eq(str(read_save(GameState.save_path).get("player_name", "")), "ミナ", "オートセーブされる")
	check(" ".join(shown_lines).contains("町"), "猫が町へ行くよう促す")
	await frames(2)
	check(garden.is_town_road_open(), "町への道が開く")

	# --- 4. セーブに名前があれば挨拶して入力を飛ばす
	check(await SceneRouter.change_area("home_exterior", "from_home"), "庭に入り直す")
	shown_lines.clear()
	var cat2: Node3D = SceneRouter.current_area.cat
	cat2.start_conversation()
	await frames(1)
	check(ui.dialogue.is_open() and "おかえり、ミナ" in ui.dialogue.current_text(), "名前で挨拶する: %s" % ui.dialogue.current_text())
	await _advance_dialogue(ui)
	check(not ui.name_input.is_open(), "名前入力は開かない")

	# --- 5. 町へ（出口トリガー経由）
	SceneRouter.current_area.town_exit.trigger()
	await wait_until(func() -> bool: return SceneRouter.current_area_id == "town" and not SceneRouter.busy, 5.0, "町へ移動")
	var town: Node3D = SceneRouter.current_area
	var sora: CharacterBody3D = town.get_worker("sora")
	check_eq(sora.state_name(), "IDLE", "ソラは待機中")

	# --- 6. 掲示板で受注
	town.board.interact(player)
	check(ui.quest_board.is_open(), "掲示板が開く")
	var listed: Array = ui.quest_board.get_listed_quest_ids()
	check("commission" in listed and "star" in listed and not ("q_street_lamp" in listed), "掲示板には新しい3タイプだけが並ぶ: %s" % str(listed))
	check(listed.any(func(i: String) -> bool: return i.begins_with("search:")), "捜索のクエストが並ぶ")
	check(ui.quest_board.accept("commission"), "開発の委託を受けられる")
	check(ui.quest_board.is_open(), "受注しても掲示板は開いたまま")
	check_eq(QuestManager.active_count(), 1, "受注中が1件")
	ui.quest_board.close_board()
	# 従来のタスク連動クエスト（フィクスチャ）で、作業 NPC・チャット・報酬の流れを確かめる
	check_eq(QuestManager.accept("q_street_lamp") != "", true, "ソラへの依頼を受注できる")
	check(QuestManager.is_active("q_street_lamp"), "クエストが進行中")
	var task_id := QuestManager.get_task_id("q_street_lamp")
	check_eq(AgentBridge.get_task(task_id).get("backend"), "process", "既定の process バックエンドで動く")
	check_eq(sora.state_name(), "WALK", "ソラが作業机へ歩き出す")

	# --- 7. 作業中の様子
	await wait_until(func() -> bool: return sora.state_name() == "WORK", 10.0, "ソラが WORK 状態になる")
	check(sora.global_position.distance_to(sora.work_position) < 0.4, "作業机の前にいる")
	check(sora.is_work_motion_running(), "作業中の動き（tween）が動いている")
	await wait_until(func() -> bool: return "%" in sora.get_status_text(), 5.0, "吹き出しに進捗 % が出る")
	await wait_until(func() -> bool: return sora.get_bubble_text() != "", 5.0, "吹き出しに say が出る")
	check(ui.hud.get_task_lines().any(func(l: String) -> bool: return "街灯" in l), "HUD に進行中のタスクが出る: %s" % str(ui.hud.get_task_lines()))

	# --- 8. 近くで T → チャットで割り込み
	player.global_position = sora.global_position + Vector3(1.0, 0.1, 1.2)
	await physics_frames(4)
	check(player.find_chat_target() == sora, "作業中のソラが T のチャット対象になる")
	check(player.open_chat_with(sora), "チャットを開ける")
	check(ui.chat_input.is_open(), "チャット入力が開く")
	check_eq(sora.state_name(), "TALK", "チャット中は TALK")
	var said := "広場の噴水の灯りもお願い"
	# 返答の直後に次のステップの say が来ると吹き出しは上書きされる。吹き出しではなく、届いた say で確かめる
	var heard: Array[String] = []
	QuestManager.quest_said.connect(func(_q: String, t: String) -> void: heard.append(t))
	check(ui.chat_input.submit(said), "発言を送れる")
	await wait_until(func() -> bool: return heard.any(func(t: String) -> bool: return said in t), 8.0, "返答が届く（発言を引用）")
	var reply := ""
	for t in heard:
		if said in t:
			reply = t
	check("『" in reply, "返答が今のステップに触れる: %s" % reply)
	check_eq(sora.state_name(), "WORK", "チャット後は WORK に戻る")

	# --- 9. 完了 → 報酬・レベルアップ・NPC は IDLE へ・オートセーブ
	await wait_until(func() -> bool: return not QuestManager.is_active("q_street_lamp"), 25.0, "クエストが完了する")
	check_eq(GameState.level, 2, "レベルアップ（120 EXP → Lv2）")
	check_eq(GameState.exp, 20, "EXP の繰り越し")
	check_eq(GameState.gold, 50, "ゴールド獲得")
	check(ui.hud.levelup_count >= 1, "レベルアップ表示が出た")
	check(ui.hud.toast_history.any(func(t: String) -> bool: return "クエスト達成" in t), "達成のトーストが出た")
	var saved := read_save(GameState.save_path)
	check_eq(int(saved.get("gold", -1)), 50, "オートセーブにゴールドが入る")
	check_eq(int(saved.get("level", -1)), 2, "オートセーブにレベルが入る")
	await wait_until(func() -> bool: return sora.state_name() == "IDLE", 10.0, "ソラが IDLE に戻る")
	check(not sora.is_work_motion_running(), "作業の動きが止まる")

	# --- 10. もう一度受注できる・家へ帰れる
	check_eq(QuestManager.can_accept("q_street_lamp"), "", "同じクエストを再受注できる")
	check(await SceneRouter.change_area("home_exterior", "from_town"), "家へ帰れる")
