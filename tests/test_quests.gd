extends "res://tests/test_case.gd"
## クエストの仕組み（フェーズ2-6）：掲示板の3タイプ（捜索・開発の委託・流れ星）、同時10件、破棄、履歴、セーブ。
## 論理（QuestManager）は main なしで、星・出会い・画面は main.tscn を起こして確かめる。

const MainScene := preload("res://scenes/main.tscn")

var main: Node3D
var ui: CanvasLayer
var player: CharacterBody3D
var toasts: Array[String] = []
var cancels: Array[String] = []
var completed: Array = []


func before_each() -> void:
	toasts = []
	cancels = []
	completed = []
	GameState.set_flag("tutorial_done", true)
	NpcDirector.enabled = true
	NpcDirector.auto_advance = false
	NpcDirector.auto_finish = false
	NpcDirector.seed_random(20261216)
	QuestManager.seed_random(777)
	QuestManager.star_chance = 0.2
	if not EventBus.toast_requested.is_connected(_on_toast):
		EventBus.toast_requested.connect(_on_toast)
	AgentBridge.commission_cancel_requested.connect(_on_cancel)
	QuestManager.quest_completed.connect(_on_completed)


func after_each() -> void:
	if EventBus.toast_requested.is_connected(_on_toast):
		EventBus.toast_requested.disconnect(_on_toast)
	AgentBridge.commission_cancel_requested.disconnect(_on_cancel)
	QuestManager.quest_completed.disconnect(_on_completed)
	NpcDirector.enabled = false
	QuestManager.max_active = 10
	QuestManager.load_templates()
	if is_instance_valid(main):
		main.queue_free()
		main = null
	await frames(2)


func _on_toast(text: String) -> void:
	toasts.append(text)


func _on_cancel(task_id: String) -> void:
	cancels.append(task_id)


func _on_completed(quest_id: String, type: String, rewards: Dictionary) -> void:
	completed.append([quest_id, type, rewards])


func _start_main() -> void:
	GameState.set_flag("wakeup_seen", true)
	main = MainScene.instantiate()
	tree().root.add_child(main)
	await wait_until(func() -> bool: return main.started and not SceneRouter.busy, 5.0, "ゲーム開始")
	ui = main.ui
	player = main.player


func _enter(area_id: String, spawn_id: String) -> void:
	await SceneRouter.change_area(area_id, spawn_id, false)
	await frames(1)


func _stars() -> Array:
	return tree().get_nodes_in_group("shooting_star").filter(func(n: Node) -> bool: return not n.is_queued_for_deletion())


# ---------------------------------------------------------------- 定義・掲示板の募集

func test_templates_loaded() -> void:
	check_eq(QuestManager.max_active, 10, "同時に受けられるのは10件")
	check(QuestManager.templates.has("search") and QuestManager.templates.has("commission") and QuestManager.templates.has("star"), "3タイプのテンプレート")
	check_eq(QuestManager.star_chance, 0.2, "流れ星の確率の既定は 0.2（データで決まる）")
	var r: Dictionary = QuestManager.templates.star.rewards
	check_eq([int(r.exp), int(r.gold)], [1000, 1000], "流れ星の報酬は 1000 EXP / 1000 G")
	r = QuestManager.templates.search.rewards
	check_eq([int(r.exp), int(r.gold)], [10, 10], "捜索の報酬は 10 EXP / 10 G")


func test_offers_one_search_per_unmet_heroine_with_area_hint() -> void:
	var offers := QuestManager.get_offers()
	var ids: Array = offers.map(func(o: Dictionary) -> String: return o.offer_id)
	check("commission" in ids and "star" in ids, "委託と流れ星が並ぶ")
	check_eq(ids.filter(func(i: String) -> bool: return i.begins_with("search:")).size(), NpcDirector.heroine_ids().size(), "捜索は会っていないヒロインの数だけ")
	var o := QuestManager.get_offer("search:claude")
	check("Claude" in str(o.title), "題名に名前が入る: %s" % o.title)
	for a in NpcDirector.roam_areas("claude"):
		check(NpcDirector.graph.area_name(str(a)) in str(o.hint), "ヒントに %s が出る: %s" % [a, o.hint])
	check(not ("q_street_lamp" in ids) and not ids.any(func(i: String) -> bool: return i.begins_with("hub:")), "フェーズ1・Hub のクエストは出ない")
	NpcDirector._meet("claude")
	ids = QuestManager.get_offers().map(func(o2: Dictionary) -> String: return o2.offer_id)
	check(not ("search:claude" in ids), "会ったヒロインの捜索は出なくなる")


# ---------------------------------------------------------------- 同時10件・拒否

func test_cap_of_ten_refuses_with_reason() -> void:
	var ids: Array[String] = []
	for i in 10:
		var q := QuestManager.accept_offer("commission")
		check(q != "", "%d 件目を受けられる" % (i + 1))
		ids.append(q)
	check_eq(QuestManager.active_count(), 10, "受注中は10件")
	var reason := QuestManager.can_accept_offer("star")
	check("10" in reason, "10件で拒否される理由: %s" % reason)
	toasts.clear()
	check_eq(QuestManager.accept_offer("star"), "", "星は受けられない")
	check_eq(QuestManager.accept_offer("search:claude"), "", "捜索も受けられない")
	check_eq(QuestManager.accept_offer("commission"), "", "委託も受けられない")
	check(toasts.any(func(t: String) -> bool: return "10" in t), "拒否の理由がトーストに出る: %s" % str(toasts))
	check_eq(QuestManager.active_count(), 10, "増えない")
	check(QuestManager.abandon(ids[0]), "1件破棄する")
	check_eq(QuestManager.can_accept_offer("star"), "", "空きができたら受けられる")


func test_cap_counts_all_types() -> void:
	check(QuestManager.accept_offer("star") != "", "星")
	check(QuestManager.accept_offer("search:claude") != "", "捜索")
	for i in 8:
		QuestManager.accept_offer("commission")
	check_eq(QuestManager.active_count(), 10, "種類をまたいで10件")
	check(QuestManager.can_accept_offer("commission") != "", "11件目は受けられない")


func test_duplicate_search_and_star_refused() -> void:
	check(QuestManager.accept_offer("search:claude") != "", "捜索を受ける")
	check(QuestManager.can_accept_offer("search:claude") != "", "同じ捜索は重ねて受けられない")
	check(QuestManager.accept_offer("search:gemini") != "", "別のヒロインは受けられる")
	check(QuestManager.accept_offer("star") != "", "星を受ける")
	check(QuestManager.can_accept_offer("star") != "", "星は同時に1件まで")
	check(QuestManager.can_accept_offer("nonsense") != "", "知らない募集は受けられない")
	check(QuestManager.can_accept_offer("search:nobody") != "", "いないヒロインの捜索は受けられない")


# ---------------------------------------------------------------- 破棄

func test_abandon_unbound_commission_does_not_cancel_task() -> void:
	var q := QuestManager.accept_offer("commission")
	check(QuestManager.abandon(q), "枠を破棄できる")
	check(cancels.is_empty(), "巻物と結びついていなければ取り消しは呼ばれない")
	check_eq(QuestManager.get_instance(q).state, "abandoned", "履歴に破棄で残る")
	check_eq(QuestManager.active_count(), 0, "進行中から消える")
	check_eq(GameState.quest_history.size(), 1, "履歴に1件")
	check(not QuestManager.abandon(q), "破棄したものは二度破棄できない")
	check(not QuestManager.abandon("q999"), "ないクエストは破棄できない")


func test_abandon_bound_commission_calls_cancel_entry_point() -> void:
	var q := QuestManager.accept_offer("commission")
	check_eq(QuestManager.bind_commission("task-77", "claude"), q, "巻物を渡すと枠に task_id が結びつく")
	check(QuestManager.abandon(q), "破棄できる")
	check_eq(cancels, ["task-77"], "Hub タスクの取り消しの入口が task_id つきで呼ばれる")
	check(not GameState.has_rewarded("task-77"), "報酬は付かない")
	check_eq(GameState.exp, 0, "EXP は増えない")


func test_abandon_search_and_star() -> void:
	var s := QuestManager.accept_offer("search:claude")
	check(QuestManager.abandon(s), "捜索を破棄")
	check_eq(QuestManager.can_accept_offer("search:claude"), "", "破棄したらまた受けられる")
	var st := QuestManager.accept_offer("star")
	check(QuestManager.abandon(st), "星を破棄")
	check_eq(QuestManager.can_accept_offer("star"), "", "星もまた受けられる")
	check(cancels.is_empty(), "委託ではないので取り消しは呼ばれない")


# ---------------------------------------------------------------- 捜索

func test_search_accept_meet_reward_once() -> void:
	var gold0 := GameState.gold
	var q := QuestManager.accept_offer("search:gemini")
	check(q != "", "捜索を受ける")
	NpcDirector._meet("claude")
	check_eq(QuestManager.active_count(), 1, "別のヒロインに会っても達成しない")
	NpcDirector._meet("gemini")
	check_eq(QuestManager.active_count(), 0, "会ったら達成")
	check_eq(GameState.gold - gold0, 10, "10G")
	var inst := QuestManager.get_instance(q)
	check_eq(inst.state, "completed", "履歴に達成で残る")
	check_eq([int(inst.granted.exp), int(inst.granted.gold)], [10, 10], "付いた報酬が残る")
	check_eq(completed.size(), 1, "達成の信号は1回")
	check_eq(int(GameState.exp), 10, "10 EXP")
	NpcDirector._meet("gemini")   # 2回目は met のままなので何も起きない
	check_eq(GameState.gold - gold0, 10, "二重には付かない")
	check_eq(QuestManager.can_accept_offer("search:gemini"), "そのクエストはありません。", "会ったヒロインの捜索はもう受けられない")


func test_meeting_before_accepting_gives_nothing() -> void:
	NpcDirector._meet("claude")
	check_eq(QuestManager.accept_offer("search:claude"), "", "会った後は受けられない")
	check_eq(GameState.gold, 0, "報酬もない")


# ---------------------------------------------------------------- 開発の委託

func test_commission_reward_formula() -> void:
	var f := func(t: int) -> Array:
		var r := QuestManager.commission_rewards(t)
		return [int(r.exp), int(r.gold)]
	check_eq(f.call(0), [100, 100], "0 トークン")
	check_eq(f.call(999), [100, 100], "端数は切り捨て（999）")
	check_eq(f.call(1000), [101, 100], "1000 で +1")
	check_eq(f.call(1999), [101, 100], "1999 はまだ +1")
	check_eq(f.call(12345), [112, 100], "12345 → 112")
	check_eq(f.call(-1), [100, 100], "不明（負）は 0 として数える")


func test_commission_slots_bind_and_complete_once() -> void:
	var a := QuestManager.accept_offer("commission")
	var b := QuestManager.accept_offer("commission")
	var c := QuestManager.accept_offer("commission")
	check(a != "" and b != "" and c != "" and a != b, "何度でも受けられる（巻物にまだ結びつかない枠）")
	check_eq(QuestManager.find_open_commission(), a, "空き枠は古い順")
	check_eq(QuestManager.get_instance(a).task_id, "", "枠は巻物と結びついていない")
	check_eq(QuestManager.bind_commission("t-1", "claude"), a, "最初の枠に結びつく")
	check_eq(QuestManager.find_open_commission(), b, "次の空き枠")
	check_eq(QuestManager.bind_commission("t-2", "codex"), b, "2つ目")
	check_eq(QuestManager.bind_commission("t-3", "gemini"), c, "3つ目")
	check_eq(QuestManager.bind_commission("t-4", "claude"), "", "空き枠がなければ結びつかない")
	check_eq(QuestManager.get_instance(a).heroine, "claude", "担当が残る")
	var gold0 := GameState.gold
	var r := QuestManager.complete_commission("t-2", 2500)
	check_eq([int(r.exp), int(r.gold)], [102, 100], "2500 トークン → 102 EXP / 100 G")
	check_eq(GameState.gold - gold0, 100, "ゴールドが付く")
	check_eq(QuestManager.get_instance(b).state, "completed", "履歴へ")
	check_eq(int(QuestManager.get_instance(b).tokens), 2500, "消費トークンが残る")
	check(GameState.has_rewarded("t-2"), "報酬済みに記録される")
	check(QuestManager.complete_commission("t-2", 9999).is_empty(), "同じタスクの報酬は1回だけ")
	check_eq(GameState.gold - gold0, 100, "二重に付かない")
	check(QuestManager.complete_commission("nothing", 10).is_empty(), "結びつかないタスクは何も起こらない")
	check_eq(QuestManager.active_count(), 2, "残りは2件")
	check_eq(completed.size(), 1, "達成の信号は1回")


# ---------------------------------------------------------------- 対話ログ

func test_dialogue_log_storage() -> void:
	var q := QuestManager.accept_offer("commission")
	check_eq(QuestManager.get_log(q).size(), 1, "受注時にシステムのログが入る")
	check(QuestManager.append_log(q, "Claude", "say", "調べています。", 1000), "追加できる")
	check(QuestManager.append_log(q, "あなた", "answer", "お願いします", 1010), "種類は answer でもよい")
	check(not QuestManager.append_log(q, "x", "bogus", "t"), "知らない種類は受け付けない")
	check(not QuestManager.append_log("q404", "x", "say", "t"), "ないクエストには入らない")
	var log := QuestManager.get_log(q)
	check_eq(log.size(), 3, "3件")
	check_eq([int(log[1].t), str(log[1].who), str(log[1].kind), str(log[1].text)], [1000, "Claude", "say", "調べています。"], "時刻・話者・種類・本文")
	QuestManager.append_log(q, "Claude", "result", "あ".repeat(QuestManager.MAX_LOG_TEXT + 50))
	check_eq(str(QuestManager.get_log(q)[3].text).length(), QuestManager.MAX_LOG_TEXT, "本文は上限で切る")
	for i in QuestManager.MAX_LOG_ENTRIES + 5:
		QuestManager.append_log(q, "s", "system", str(i))
	check_eq(QuestManager.get_log(q).size(), QuestManager.MAX_LOG_ENTRIES, "ログの件数に上限がある")
	check(QuestManager.set_log(q, [{"t": 5, "who": "a", "kind": "say", "text": "b"}, {"kind": "bogus"}]), "置き換えられる")
	check_eq(QuestManager.get_log(q).size(), 1, "不正な項目は捨てる")


# ---------------------------------------------------------------- 保存・履歴・移行

func test_active_and_history_survive_save_load() -> void:
	var a := QuestManager.accept_offer("commission")
	QuestManager.bind_commission("t-9", "claude")
	QuestManager.append_log(a, "Claude", "say", "こんにちは", 123)
	var s := QuestManager.accept_offer("search:claude")
	var st := QuestManager.accept_offer("star")
	QuestManager.abandon(st)
	NpcDirector._meet("claude")   # 捜索が達成になる
	check(GameState.save_game(), "保存できる")
	var saved := read_save(GameState.save_path)
	check_eq((saved.quests as Array).size(), 1, "セーブに進行中が1件")
	check_eq((saved.quest_history as Array).size(), 2, "セーブに履歴が2件")
	GameState.reset_state()
	check_eq(GameState.quests.size() + GameState.quest_history.size(), 0, "リセットで空")
	check(GameState.load_game(), "読み込める")
	check_eq(GameState.quests.size(), 1, "進行中が戻る")
	check_eq(str(GameState.quests[0].id), a, "id が同じ")
	check_eq(str(GameState.quests[0].task_id), "t-9", "task_id が戻る")
	check_eq(QuestManager.get_log(a)[2].text, "こんにちは", "ログが戻る")
	check_eq(GameState.quest_history.size(), 2, "履歴が戻る")
	check_eq(QuestManager.get_instance(s).state, "completed", "達成の履歴")
	check_eq(QuestManager.get_instance(st).state, "abandoned", "破棄の履歴")
	var next := QuestManager.accept_offer("commission")
	check(next != a and next != s and next != st, "id は読み込み後も重ならない: %s" % next)


func test_history_is_capped() -> void:
	QuestManager.history_max = 3
	var ids: Array[String] = []
	for i in 5:
		var q := QuestManager.accept_offer("commission")
		ids.append(q)
		QuestManager.abandon(q)
	check_eq(GameState.quest_history.size(), 3, "履歴は上限まで")
	check_eq(str(GameState.quest_history[2].id), ids[4], "新しい順に残る")
	check(QuestManager.get_instance(ids[0]).is_empty(), "古いものから消える")
	QuestManager.history_max = 100


func test_old_save_migrates_to_current_schema() -> void:
	var f := FileAccess.open(GameState.save_path, FileAccess.WRITE)
	f.store_string('{"schema_version": 4, "player_name": "ミナ", "level": 3, "exp": 5, "gold": 40, "flags": {"quest_done:q_street_lamp": 2}, "items": {"brush_ink": 1}, "rewarded_tasks": ["t-1"]}')
	f.close()
	GameState.reset_state()
	check(GameState.load_game(), "v4 のセーブを読める")
	check_eq(GameState.player_name, "ミナ", "もとの内容が残る")
	check_eq(GameState.gold, 40, "ゴールド")
	check(GameState.has_rewarded("t-1"), "報酬済みも残る")
	check_eq(GameState.quests.size(), 0, "進行中は空")
	check_eq(GameState.quest_history.size(), 0, "履歴は空")
	check(QuestManager.accept_offer("star") != "", "新しい仕組みで受けられる")
	GameState.save_game()
	var saved := read_save(GameState.save_path)
	check_eq(int(saved.schema_version), GameState.SCHEMA_VERSION, "保存すると現行の版")
	check_eq(GameState.SCHEMA_VERSION, 5, "版は5")
	# 壊れた項目は捨てる
	f = FileAccess.open(GameState.save_path, FileAccess.WRITE)
	f.store_string('{"schema_version": 5, "quests": [1, "a", {"id": "q3", "type": "star", "title": "星"}, {"id": "q3", "type": "star"}, {"type": "x"}], "quest_history": "壊れている", "quest_seq": "x"}')
	f.close()
	GameState.reset_state()
	check(GameState.load_game(), "壊れた項目があっても読める")
	check_eq(GameState.quests.size(), 1, "正しい1件だけ残る（重複・不正は捨てる）")
	check_eq(GameState.quest_history.size(), 0, "履歴は空")
	check(GameState.quest_seq >= 3, "連番は既存の id より先へ進む")


# ---------------------------------------------------------------- 流れ星（main あり）

func test_star_spawn_is_deterministic_with_fixed_seed() -> void:
	await _start_main()
	QuestManager.star_chance = 0.5
	QuestManager.accept_offer("star")
	var expect := RandomNumberGenerator.new()
	expect.seed = 4242
	QuestManager.seed_random(4242)
	var route := [["town", "from_home"], ["pond", "from_town"], ["town", "from_pond"], ["forest", "from_town"], ["pond", "from_forest"], ["town", "from_pond"], ["pond", "from_town"], ["town", "from_pond"]]
	var any_fell := false
	var any_skipped := false
	for r in route:
		var should := expect.randf() < 0.5
		await _enter(str(r[0]), str(r[1]))
		check_eq(QuestManager.get_star() != null, should, "%s：乱数どおりに落ちる/落ちない（%s）" % [r[0], should])
		check(_stars().size() <= 1, "星は同時に1個まで")
		any_fell = any_fell or should
		any_skipped = any_skipped or not should
	check(any_fell and any_skipped, "落ちる回も落ちない回もあった（乱数の経路が確かめられている）")


func test_star_only_while_quest_active_and_outdoors() -> void:
	await _start_main()
	QuestManager.star_chance = 1.0
	await _enter("town", "from_home")
	check(QuestManager.get_star() == null, "受けていなければ落ちない")
	QuestManager.accept_offer("star")
	await _enter("home_interior", "door")
	check(QuestManager.get_star() == null, "屋内には落ちない")
	await _enter("town", "from_home")
	check(QuestManager.get_star() != null, "屋外ならかならず落ちる（確率1）")
	QuestManager.star_chance = 0.0
	await _enter("pond", "from_town")
	check(QuestManager.get_star() == null, "確率0なら落ちない")


func test_star_falls_lands_and_is_picked_up() -> void:
	await _start_main()
	await _enter("town", "from_home")
	QuestManager.star_chance = 1.0
	var gold0 := GameState.gold
	QuestManager.accept_offer("star")
	var fell: Array[String] = []
	QuestManager.star_fell.connect(func(a: String) -> void: fell.append(a))
	await _enter("pond", "from_town")
	var star: Node3D = QuestManager.get_star()
	check(star != null and star.get_parent() == SceneRouter.current_area, "星は移動先のエリアに落ちる")
	check_eq(fell, ["pond"], "星が落ちた信号")
	check(not star.is_landed(), "落ちている途中")
	check(not star.can_interact(), "落ちている間は拾えない")
	star.skip_fall()
	check(star.is_landed(), "着地すると光る星になる")
	check(star.can_interact() and star.is_in_group("interactable"), "着地したら拾える")
	check_eq(star.get_interact_prompt(), "流れ星を拾う", "プロンプト")
	# 着地点はぶらぶら歩く範囲の中（地面の上）
	var inside := false
	for r in NpcDirector.graph.wander_rects("pond"):
		if star.position.x >= r[0] and star.position.x <= r[2] and star.position.z >= r[1] and star.position.z <= r[3]:
			inside = true
	check(inside, "着地点は歩ける範囲の中: %s" % star.position)
	player.global_position = star.global_position + Vector3(1.0, 0.1, 0.0)
	await physics_frames(4)
	check_eq(player.find_interact_target(), star, "近づくと E で拾える")
	star.interact(player)   # E キー
	check_eq(int(GameState.gold) - gold0, 1000, "1000 G")
	check_eq(completed.size(), 1, "達成")
	check_eq([int(completed[0][2].exp), int(completed[0][2].gold)], [1000, 1000], "1000 EXP / 1000 G")
	check_eq(QuestManager.active_count(), 0, "進行中から消える")
	check_eq(QuestManager.get_instance(str(completed[0][0])).state, "completed", "履歴へ")
	star.interact(player)   # 連打しても二重には付かない
	check_eq(int(GameState.gold) - gold0, 1000, "二重には付かない")
	check(QuestManager.get_star() == null, "拾った星は星として数えない")
	await wait_until(func() -> bool: return _stars().is_empty(), 3.0, "拾った星は消える")


func test_star_removed_when_leaving_area_and_one_at_a_time() -> void:
	await _start_main()
	QuestManager.star_chance = 1.0
	QuestManager.accept_offer("star")
	await _enter("town", "from_home")
	var first := QuestManager.get_star()
	check(first != null, "星が落ちる")
	check_eq(QuestManager.accept_offer("star"), "", "2件目の星は受けられない")
	QuestManager.star_chance = 0.0
	await _enter("pond", "from_town")
	await frames(2)
	check(not is_instance_valid(first) or first.is_queued_for_deletion(), "エリアを出たら星は消える")
	check(QuestManager.get_star() == null and _stars().is_empty(), "星は残らない")
	check_eq(QuestManager.active_count(), 1, "クエストは進行中のまま")
	# 受けたまま町に戻れば、また落ちうる
	QuestManager.star_chance = 1.0
	await _enter("town", "from_pond")
	check(QuestManager.get_star() != null, "戻ればまた落ちる")
	QuestManager.abandon(QuestManager.get_active_quests()[0].id)
	check(QuestManager.get_star() == null, "破棄すると落ちている星も消える")


# ---------------------------------------------------------------- 通し（main あり）

func test_e2e_search_accept_move_meet_reward() -> void:
	await _start_main()
	await _enter("town", "from_home")
	var town: Node3D = SceneRouter.current_area
	town.board.interact(player)
	check(ui.quest_board.is_open(), "掲示板が開く")
	check("search:claude" in ui.quest_board.get_listed_quest_ids(), "Claude の捜索が並ぶ")
	check(ui.quest_board.accept("search:claude"), "受注（掲示板は開いたまま）")
	check(ui.quest_board.is_open(), "続けて受けられる")
	check("受注中 1" in ui.quest_board.get_count_text(), "件数が出る: %s" % ui.quest_board.get_count_text())
	ui.quest_board.close_board()
	await _enter("pond", "from_town")
	NpcDirector.place("claude", "pond", player.global_position + Vector3(1.8, 0, 0))
	var actor: Node3D = NpcDirector.get_actor("claude")
	check_eq(QuestManager.active_count(), 1, "会うまでは進行中")
	actor.interact(player)
	await wait_until(func() -> bool: return ui.dialogue.is_open(), 3.0, "会話が始まる")
	check_eq(QuestManager.active_count(), 0, "会って話したら達成")
	check_eq(GameState.gold, 10, "10G")
	check_eq(GameState.exp, 10, "10EXP")
	check(toasts.any(func(t: String) -> bool: return "クエスト達成" in t), "達成のトースト")
	for i in 20:
		if ui.dialogue.is_open():
			ui.dialogue.advance()
		await frames(2)
	ui.quest_log.open("history")
	check_eq(ui.quest_log.row_ids().size(), 1, "履歴に残る")
	ui.close_all()


func test_e2e_star_accept_move_pickup() -> void:
	await _start_main()
	await _enter("town", "from_home")
	var town: Node3D = SceneRouter.current_area
	town.board.interact(player)
	check(ui.quest_board.accept("star"), "星を受注")
	check(not ui.quest_board.accept("star"), "2件目は受けられない")
	check(ui.quest_board.get_message() != "", "理由が画面に出る: %s" % ui.quest_board.get_message())
	ui.quest_board.close_board()
	QuestManager.star_chance = 1.0
	await _enter("forest", "from_town")
	var star := QuestManager.get_star()
	check(star != null, "移動先に星が落ちる")
	star.skip_fall()
	player.global_position = star.global_position + Vector3(1.0, 0.1, 0.0)
	await physics_frames(4)
	check_eq(player.find_interact_target(), star, "E で拾える")
	player.find_interact_target().interact(player)
	check_eq(GameState.gold, 1000, "1000G")
	check(GameState.level >= 2, "1000 EXP でレベルが上がる: Lv%d" % GameState.level)
	check_eq(QuestManager.active_count(), 0, "達成")


# ---------------------------------------------------------------- クエスト画面

func test_quest_log_screen_tabs_detail_and_abandon() -> void:
	await _start_main()
	var log: Control = ui.quest_log
	var key := InputEventAction.new()
	key.action = "quest_log"
	key.pressed = true
	log._unhandled_input(key)
	check(log.is_open(), "J キーで開く")
	check("0 / 10" in log.get_count_text(), "件数: %s" % log.get_count_text())
	log._unhandled_input(key)
	check(not log.is_open(), "J キーで閉じる")
	var c := QuestManager.accept_offer("commission")
	var s := QuestManager.accept_offer("search:claude")
	var st := QuestManager.accept_offer("star")
	QuestManager.bind_commission("t-5", "claude")
	QuestManager.append_log(c, "Claude", "say", "資料を読んでいます。", 1767225600)
	QuestManager.append_log(c, "Claude", "question", "どちらの方針にしますか？", 1767225660)
	QuestManager.append_log(c, "あなた", "answer", "安全な方で", 1767225720)
	log.open()
	check_eq(log.row_ids().size(), 3, "進行中が3件並ぶ")
	check("受注 " in log.get_row_text(c) and "委託" in log.get_row_text(c), "行に種類・状態・時刻が出る: %s" % log.get_row_text(c))
	log.select(c)
	var detail: String = log.get_detail_text()
	check("作業中" in detail and "EXP 100" in detail and "t-5" in detail, "詳細に状態・報酬・task_id: %s" % detail)
	var lines: Array = log.detail_lines()
	check_eq(lines.size(), 5, "対話ログが全部出る（システム2件＋3件）")
	check("Claude" in lines[2] and "say" in lines[2] and "資料を読んでいます。" in lines[2], "時刻・話者・種類・本文: %s" % lines[2])
	check("question" in lines[3] and "answer" in lines[4] and "あなた" in lines[4], "種類と話者")
	log.select(s)
	check(log.detail_lines().is_empty(), "委託以外にはログは出ない")
	# 破棄は確認をはさむ
	log.select(c)
	check(log.request_abandon(), "破棄の確認が出る")
	check(log.is_confirming(), "確認中")
	log.cancel_abandon()
	check_eq(QuestManager.active_count(), 3, "やめれば何も起きない")
	check(cancels.is_empty(), "取り消しも呼ばれない")
	log.request_abandon()
	check(log.confirm_abandon(), "確認して破棄")
	check_eq(cancels, ["t-5"], "タスクの取り消しが呼ばれる")
	check_eq(log.row_ids().size(), 2, "一覧から消える")
	log.show_tab("history")
	check_eq(log.row_ids(), [c], "履歴に破棄で残る")
	check("破棄" in log.get_row_text(c), "状態が出る: %s" % log.get_row_text(c))
	log.select(c)
	check(log.detail_lines().size() >= 5, "履歴からもログを読める")
	check(not log.request_abandon(), "履歴のものは破棄できない")
	NpcDirector._meet("claude")
	log.show_tab("history")
	check_eq(log.row_ids().size(), 2, "達成も履歴に並ぶ")
	check("EXP 10 ／ 10 G" in QuestManager.reward_text(QuestManager.get_instance(s)), "達成した報酬が出る")
	ui.close_all()
	check(not log.is_open(), "close_all で閉じる")
	check(not QuestManager.get_instance(st).is_empty(), "星はまだ進行中")
