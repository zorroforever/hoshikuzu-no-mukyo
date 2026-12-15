extends "res://tests/test_case.gd"
## 自宅の初期資源・道具屋・所持品と巻物（フェーズ2-3）。
## 所持品・買い物・巻物の処理は Items / GameState に対して、画面と通しは main.tscn に対して確かめる。

const MainScene := preload("res://scenes/main.tscn")
const HomeInterior := preload("res://scenes/areas/home_interior.gd")

var main: Node3D
var ui: CanvasLayer
var player: CharacterBody3D


func after_each() -> void:
	if is_instance_valid(main):
		main.queue_free()
		main = null
	await frames(2)


## main.tscn を始める。seen_wakeup が true なら目覚めの演出は出さない。
func _start_main(seen_wakeup := true) -> void:
	if seen_wakeup:
		GameState.set_flag(HomeInterior.FLAG_WAKEUP_SEEN, true)
	main = MainScene.instantiate()
	tree().root.add_child(main)
	await wait_until(func() -> bool: return main.started and not SceneRouter.busy, 5.0, "ゲーム開始")
	ui = main.ui
	player = main.player


## 会話・名前入力・演出の会話を読み進める（開いている間だけ）。
func _advance_dialogue(timeout_sec := 8.0) -> void:
	var deadline := Time.get_ticks_msec() + int(timeout_sec * 1000.0)
	while Time.get_ticks_msec() < deadline:
		if ui.dialogue.is_open():
			ui.dialogue.advance()
		elif ui.name_input.is_open():
			return
		else:
			await frames(3)
			if not ui.dialogue.is_open():
				return
		await frames(1)


func _item_ids() -> Array:
	return Items.defs.keys()


# ---------------------------------------------------------------- データ

func test_item_definitions() -> void:
	check_eq(Items.shop_stock, ["brush_ink", "blank_scroll", "return_scroll"] as Array[String], "品ぞろえは3つだけ")
	check_eq(Items.price_of("brush_ink"), 4, "筆と墨は 4G")
	check_eq(Items.price_of("blank_scroll"), 10, "白紙の巻物は 10G")
	check_eq(Items.price_of("return_scroll"), 10, "帰還の巻物は 10G")
	for id in ["brush_ink", "blank_scroll", "return_scroll", "request_scroll", "result_scroll"]:
		check(Items.defs.has(id), "%s の定義がある" % id)
		check(Items.item_name(id) != id, "%s に表示名がある" % id)


# ---------------------------------------------------------------- 所持品のセーブ・ロード・移行

func test_inventory_save_and_load() -> void:
	GameState.add_item("brush_ink", 3)
	GameState.add_item("return_scroll", 1)
	var req := GameState.add_scroll({"item_id": "request_scroll", "title": "題", "prompt": "本文\n2行目", "created_at": 1700000000})
	var res := GameState.add_scroll({"item_id": "result_scroll", "title": "成果", "task_id": "t1-2-abc", "extra": {"k": "v"}})
	check(str(req.id) != "" and str(res.id) != "" and req.id != res.id, "巻物に重ならない id が付く")
	check(GameState.save_game(), "セーブできる")
	GameState.reset_state()
	check_eq(GameState.item_count("brush_ink"), 0, "リセットで所持品も空")
	check_eq(GameState.scrolls.size(), 0, "リセットで巻物も空")
	check(GameState.load_game(), "ロードできる")
	check_eq(GameState.item_count("brush_ink"), 3, "筆と墨の数が戻る")
	check_eq(GameState.item_count("return_scroll"), 1, "帰還の巻物の数が戻る")
	check_eq(GameState.item_count("blank_scroll"), 0, "持っていないものは 0")
	var r := GameState.get_scroll(req.id)
	check_eq(r.get("prompt", ""), "本文\n2行目", "依頼の巻物の本文が戻る（改行つき）")
	check_eq(r.get("title", ""), "題", "題が戻る")
	check_eq(int(r.get("created_at", 0)), 1700000000, "作成日時が戻る")
	var s := GameState.get_scroll(res.id)
	check_eq(s.get("task_id", ""), "t1-2-abc", "完成した巻物の task_id が戻る")
	check_eq(s.get("item_id", ""), "result_scroll", "完成した巻物も同じ仕組みで持てる")
	check_eq(s.get("extra", {}), {"k": "v"}, "知らないキーもそのまま戻る")
	check_eq(int(read_save(GameState.save_path).get("schema_version", -1)), 5, "保存形式は v5")


func test_inventory_stack_rules() -> void:
	check_eq(GameState.add_item("brush_ink", 5), 5, "5個足せる")
	check(not GameState.remove_item("brush_ink", 6), "足りない分は減らせない")
	check_eq(GameState.item_count("brush_ink"), 5, "失敗しても減らない")
	check(GameState.remove_item("brush_ink", 5), "ちょうど使い切れる")
	check(not GameState.items.has("brush_ink"), "0 個の項目は持たない")
	check_eq(GameState.add_item("brush_ink", 500, 99), 99, "上限までしか足せない")
	check(not GameState.remove_scroll("nothing"), "無い巻物は捨てられない")


func test_migration_v1_and_v2_to_v3() -> void:
	# v1（rewarded_tasks も items も無い）
	var f := FileAccess.open(GameState.save_path, FileAccess.WRITE)
	f.store_string('{"schema_version": 1, "player_name": "ミナ", "level": 3, "exp": 5, "gold": 40, "flags": {"tutorial_done": true}}')
	f.close()
	check(GameState.load_game(), "v1 を読める")
	check_eq(GameState.gold, 40, "v1 のお金が残る")
	check_eq(GameState.items.size(), 0, "v1 の所持品は空")
	check_eq(GameState.scrolls.size(), 0, "v1 の巻物は空")
	GameState.add_item("brush_ink", 2)
	GameState.save_game()
	check_eq(int(read_save(GameState.save_path).get("schema_version", -1)), 5, "保存すると v5")
	# v2（rewarded_tasks あり）
	f = FileAccess.open(GameState.save_path, FileAccess.WRITE)
	f.store_string('{"schema_version": 2, "player_name": "ミナ", "level": 2, "gold": 7, "flags": {}, "rewarded_tasks": ["t-1", "t-2"]}')
	f.close()
	check(GameState.load_game(), "v2 を読める")
	check_eq(GameState.rewarded_tasks, ["t-1", "t-2"] as Array[String], "v2 の付与済みタスクが残る")
	check_eq(GameState.items.size(), 0, "v2 の所持品は空")
	check_eq(GameState.scrolls.size(), 0, "v2 の巻物は空")
	# v0（schema_version なし）
	f = FileAccess.open(GameState.save_path, FileAccess.WRITE)
	f.store_string('{"player_name": "むかし", "gold": 3}')
	f.close()
	check(GameState.load_game(), "v0 を読める")
	check_eq(GameState.gold, 3, "v0 のお金")
	# 壊れた所持品は無視される
	f = FileAccess.open(GameState.save_path, FileAccess.WRITE)
	f.store_string('{"schema_version": 3, "items": {"brush_ink": "x", "blank_scroll": 2, "": 5, "return_scroll": -1}, "scrolls": [1, "a", {"title": "id なし"}]}')
	f.close()
	check(GameState.load_game(), "壊れた所持品でも読める")
	check_eq(GameState.items, {"blank_scroll": 2}, "正しい個数だけ残る")
	check_eq(GameState.scrolls.size(), 1, "辞書の巻物だけ残る")
	check(str(GameState.scrolls[0].get("id", "")) != "", "id の無い巻物には id が付く")


# ---------------------------------------------------------------- 道具屋

func test_buy_success_and_exact_price() -> void:
	GameState.gold = 100
	var r := Items.buy("brush_ink")
	check(r.ok, "筆と墨を買える")
	check_eq(GameState.gold, 96, "所持金は価格ぴったり（4G）減る")
	check_eq(GameState.item_count("brush_ink"), 1, "筆と墨が1つ増える")
	check(Items.buy("blank_scroll").ok, "白紙の巻物を買える")
	check_eq(GameState.gold, 86, "10G 減る")
	check(Items.buy("return_scroll").ok, "帰還の巻物を買える")
	check_eq(GameState.gold, 76, "もう10G 減る")
	check_eq(GameState.item_count("blank_scroll"), 1, "白紙の巻物 1")
	check_eq(GameState.item_count("return_scroll"), 1, "帰還の巻物 1")
	check_eq(int(read_save(GameState.save_path).get("gold", -1)), 76, "買い物のあとオートセーブされる")
	# 手持ちがちょうど価格のときは買えて 0G になる
	GameState.gold = 10
	check(Items.buy("blank_scroll").ok, "ちょうど 10G で買える")
	check_eq(GameState.gold, 0, "ちょうど 0G になる")


func test_buy_without_enough_gold() -> void:
	GameState.gold = 9
	var r := Items.buy("return_scroll")
	check(not r.ok, "10G に 1G 足りないと買えない")
	check("お金が足りません" in str(r.reason) and "1 G" in str(r.reason), "理由に不足額が出る: %s" % r.reason)
	check_eq(GameState.gold, 9, "所持金は減らない")
	check_eq(GameState.item_count("return_scroll"), 0, "道具は増えない")
	GameState.gold = 3
	check(not Items.buy("brush_ink").ok, "筆と墨(4G)も 3G では買えない")
	check(not Items.buy("request_scroll").ok, "品ぞろえに無いものは買えない")
	check("売っていません" in str(Items.buy("nothing").reason), "知らないものは売っていない")


func test_buy_stack_limit() -> void:
	GameState.gold = 1000
	GameState.add_item("brush_ink", 99)
	var r := Items.buy("brush_ink")
	check(not r.ok and "これ以上は持てません" in str(r.reason), "上限では買えない: %s" % r.reason)
	check_eq(GameState.gold, 1000, "上限で断られたらお金は減らない")


func test_shop_ui_shows_gold_counts_and_reasons() -> void:
	await _start_main()
	GameState.set_flag("shop_met", true)
	GameState.gold = 14
	ui.shop.open()
	check(ui.shop.is_open() and EventBus.is_modal_open(), "ショップ画面が開く（モーダル）")
	check_eq(ui.shop.get_listed_item_ids(), ["brush_ink", "blank_scroll", "return_scroll"], "3つだけ並ぶ")
	check("14 G" in ui.shop.get_gold_text(), "所持金が出る: %s" % ui.shop.get_gold_text())
	check("0" in ui.shop.get_owned_text("brush_ink"), "持っている数が出る: %s" % ui.shop.get_owned_text("brush_ink"))
	check(ui.shop.buy("brush_ink").ok, "買える")
	check("10 G" in ui.shop.get_gold_text(), "買うと所持金の表示が変わる: %s" % ui.shop.get_gold_text())
	check("1" in ui.shop.get_owned_text("brush_ink"), "持っている数が増える: %s" % ui.shop.get_owned_text("brush_ink"))
	check(ui.shop.buy("blank_scroll").ok, "ちょうど買える")
	check_eq(GameState.gold, 0, "0 G")
	check(not ui.shop.buy("return_scroll").ok, "お金が無いと買えない")
	check("お金が足りません" in ui.shop.get_message(), "理由が画面に出る: %s" % ui.shop.get_message())
	ui.shop.close_shop()
	check(not EventBus.is_modal_open(), "閉じるとモーダルが外れる")


func test_shopkeeper_in_town() -> void:
	await _start_main()
	check(await SceneRouter.change_area("town", "from_home"), "町へ")
	var town: Node3D = SceneRouter.current_area
	var keeper: Node3D = town.shopkeeper
	check(keeper != null and keeper.is_in_group("interactable"), "店主がいて調べられる")
	# 店主のそばに立つと調べる対象になる（カウンターの東側）
	player.global_position = Vector3(-7.4, 0.1, 1.5)
	await physics_frames(4)
	check(player.find_interact_target() == keeper, "カウンターの前で店主を調べられる")
	# 初めてはあいさつ → ショップ
	check(not GameState.get_flag("shop_met", false), "初対面")
	keeper.interact(player)
	await frames(1)
	check(ui.dialogue.is_open() and ui.dialogue.current_speaker() == "モコ", "店主があいさつする")
	check(not ui.shop.is_open(), "あいさつの間はショップは開かない")
	await _advance_dialogue()
	await wait_until(func() -> bool: return ui.shop.is_open(), 3.0, "あいさつのあとショップが開く")
	ui.shop.close_shop()
	# 2回目からはすぐ開く
	keeper.interact(player)
	await frames(1)
	check(ui.shop.is_open() and not ui.dialogue.is_open(), "2回目はすぐショップが開く")
	ui.shop.close_shop()


# ---------------------------------------------------------------- 自宅の机

func test_desks_give_resources_once() -> void:
	await _start_main()
	var home: Node3D = SceneRouter.current_area
	check_eq(SceneRouter.current_area_id, "home_interior", "自宅にいる")
	check_eq(GameState.gold, 0, "最初は 0G")
	check(home.study_desk.interact(player), "勉強机で初期資金をもらえる")
	check_eq(GameState.gold, 100, "100G")
	await _advance_dialogue()
	check(not home.study_desk.interact(player), "2回目はもらえない")
	check_eq(GameState.gold, 100, "2回目で増えない")
	check(not home.study_desk.pickup_visual.visible, "もらうと机の上の見た目が消える")
	await _advance_dialogue()
	check(home.kitchen_desk.interact(player), "キッチンの机で巻物をもらえる")
	check_eq(GameState.item_count("blank_scroll"), 2, "白紙の巻物 ×2")
	await _advance_dialogue()
	check(not home.kitchen_desk.interact(player), "2回目はもらえない")
	check_eq(GameState.item_count("blank_scroll"), 2, "2回目で増えない")
	await frames(1)
	check(ui.dialogue.is_open() and "もう何もない" in ui.dialogue.current_text(), "2回目は「もう何もない」: %s" % ui.dialogue.current_text())
	await _advance_dialogue()
	var saved := read_save(GameState.save_path)
	check_eq(int(saved.get("gold", -1)), 100, "もらったあとオートセーブされる")
	check_eq(int(saved.get("items", {}).get("blank_scroll", 0)), 2, "巻物もセーブされる")
	# ロードし直して家に入り直しても、もう1回もらうことはできない
	GameState.load_game()
	check(await SceneRouter.change_area("home_interior", "door"), "家に入り直す")
	var home2: Node3D = SceneRouter.current_area
	check(home2.study_desk.is_taken() and home2.kitchen_desk.is_taken(), "もらった記録がセーブをまたいで残る")
	check(not home2.study_desk.pickup_visual.visible and not home2.kitchen_desk.pickup_visual.visible, "入り直しても見た目は消えたまま")
	check(not home2.study_desk.interact(player), "入り直してももらえない")
	check_eq(GameState.gold, 100, "お金は 100G のまま")
	ui.close_all()


func test_desks_reachable_from_the_bed_and_kitchen() -> void:
	await _start_main()
	await physics_frames(6)
	var home: Node3D = SceneRouter.current_area
	check(player.global_position.y > 2.4, "2階のベッドの上で始まる（y=%.2f）" % player.global_position.y)
	check(player.find_interact_target() == home.study_desk, "目覚めた場所から勉強机を調べられる（ベッドの横）: %s" % str(player.find_interact_target()))
	player.global_position = home.kitchen_desk.global_position + Vector3(0.0, 0.1, 1.0)
	await physics_frames(6)
	check(player.find_interact_target() == home.kitchen_desk, "キッチンの机の前で調べられる")
	check("キッチンの机" in player.find_interact_target().get_interact_prompt(), "操作ヒントに名前が出る")


# ---------------------------------------------------------------- 目覚めの演出

func test_wakeup_plays_and_can_be_skipped() -> void:
	await _start_main(false)
	var home: Node3D = SceneRouter.current_area
	check(home.wakeup_active, "名前もセーブも無いと目覚めの演出から始まる")
	check(EventBus.is_modal_open(), "演出中は動けない")
	check(ui.dialogue.is_open(), "独白が出る")
	check(player.global_position.y > 2.4, "2階のベッドの上にいる")
	check(not GameState.get_flag(HomeInterior.FLAG_WAKEUP_SEEN, false), "演出の途中はまだ見たことにならない")
	var finished := {"skipped": null}
	home.wakeup_finished.connect(func(s: bool) -> void: finished["skipped"] = s)
	home.skip_wakeup()   # Esc と同じ
	await wait_until(func() -> bool: return not home.wakeup_active, 3.0, "読み飛ばすとすぐ終わる")
	check_eq(finished["skipped"], true, "読み飛ばしとして終わる")
	check(not EventBus.is_modal_open(), "演出が終わると動ける")
	check(GameState.get_flag(HomeInterior.FLAG_WAKEUP_SEEN, false), "見たことが記録される")
	check(bool(read_save(GameState.save_path).get("flags", {}).get(HomeInterior.FLAG_WAKEUP_SEEN, false)), "セーブにも残る")
	# 同じゲームで入り直しても出ない
	check(await SceneRouter.change_area("home_interior", "bed"), "ベッドへ入り直す")
	check(not SceneRouter.current_area.wakeup_active, "2回目は出ない")


func test_wakeup_reads_through() -> void:
	await _start_main(false)
	var home: Node3D = SceneRouter.current_area
	var finished := {"skipped": null}
	home.wakeup_finished.connect(func(s: bool) -> void: finished["skipped"] = s)
	var deadline := Time.get_ticks_msec() + 15000
	while home.wakeup_active and Time.get_ticks_msec() < deadline:
		if ui.dialogue.is_open():
			ui.dialogue.advance()
		await frames(1)
	check(not home.wakeup_active, "最後まで読むと終わる")
	check_eq(finished["skipped"], false, "読み飛ばしではない")
	check(not EventBus.is_modal_open(), "終わると動ける")
	check(GameState.get_flag(HomeInterior.FLAG_WAKEUP_SEEN, false), "見たことが記録される")


func test_wakeup_not_shown_for_named_save() -> void:
	GameState.player_name = "ミナ"
	GameState.set_flag("tutorial_done", true)
	GameState.save_game()
	GameState.reset_state()
	GameState.load_game()
	await _start_main(false)
	check(not SceneRouter.current_area.wakeup_active, "名前入りのセーブから再開すると出ない")
	check(not EventBus.is_modal_open() and not ui.dialogue.is_open(), "すぐ動ける")
	check_eq(GameState.player_name, "ミナ", "名前は残っている")


# ---------------------------------------------------------------- 帰還の巻物

func test_return_scroll_teleports_home() -> void:
	await _start_main()
	check(await SceneRouter.change_area("town", "from_home"), "町へ")
	GameState.add_item("return_scroll", 2)
	var r: Dictionary = await Items.use_return_scroll()
	check(r.ok, "使える: %s" % r.get("reason", ""))
	check_eq(SceneRouter.current_area_id, "home_interior", "自宅へ移動する")
	check_eq(GameState.item_count("return_scroll"), 1, "1つ消費する")
	check(player.global_position.distance_to(Vector3(-2.8, 0.05, -2.2)) < 0.6, "自宅1階の玄関の内側にいる（%s）" % str(player.global_position))
	check(player.global_position.y < 0.5, "1階にいる")
	check(not EventBus.is_modal_open() and not SceneRouter.busy, "動ける状態で着く")
	check_eq(int(read_save(GameState.save_path).get("items", {}).get("return_scroll", -1)), 1, "消費がセーブされる")


func test_return_scroll_refusals() -> void:
	await _start_main()
	check(await SceneRouter.change_area("town", "from_home"), "町へ")
	# 持っていない
	var r: Dictionary = await Items.use_return_scroll()
	check(not r.ok and "持っていません" in str(r.reason), "持っていないと使えない: %s" % r.reason)
	check_eq(SceneRouter.current_area_id, "town", "動かない")
	GameState.add_item("return_scroll", 1)
	# 会話中
	ui.dialogue.show_lines("テスト", ["会話中です。"])
	check(ui.dialogue.is_open(), "会話が開いている")
	r = await Items.use_return_scroll()
	check(not r.ok and "会話中" in str(r.reason), "会話中は使えない: %s" % r.reason)
	check_eq(GameState.item_count("return_scroll"), 1, "消費されない")
	check_eq(SceneRouter.current_area_id, "town", "動かない")
	ui.close_all()
	# ほかの画面（ショップ）の上
	ui.shop.open()
	r = await Items.use_return_scroll()
	check(not r.ok, "ほかの画面の上からは使えない")
	check_eq(GameState.item_count("return_scroll"), 1, "消費されない")
	ui.close_all()
	# 自宅の中
	await SceneRouter.change_area("home_interior", "door")
	r = await Items.use_return_scroll()
	check(not r.ok and "自宅" in str(r.reason), "自宅の中では使わない: %s" % r.reason)
	check_eq(GameState.item_count("return_scroll"), 1, "消費されない")


# ---------------------------------------------------------------- 巻物を書く

func test_write_request_scroll_consumes_and_creates() -> void:
	GameState.add_item("blank_scroll", 2)
	GameState.add_item("brush_ink", 3)
	var text := "  ログイン画面のバグを直して\n\nテストも足してください。  "
	var r := Items.write_request_scroll(text)
	check(r.ok, "書ける: %s" % r.get("reason", ""))
	check_eq(GameState.item_count("blank_scroll"), 1, "白紙の巻物を1枚消費")
	check_eq(GameState.item_count("brush_ink"), 2, "筆と墨を1つ消費")
	check_eq(GameState.scrolls.size(), 1, "依頼の巻物が1つできる")
	var s: Dictionary = r.scroll
	check_eq(s.item_id, "request_scroll", "依頼の巻物")
	check_eq(s.title, "ログイン画面のバグを直して", "題は1行目")
	check_eq(s.prompt, "ログイン画面のバグを直して\n\nテストも足してください。", "本文は前後の空白だけ削って保持")
	check(str(s.id) != "" and int(s.created_at) > 1600000000, "id と作成日時がある")
	var r2 := Items.write_request_scroll("2本目")
	check(r2.ok and r2.scroll.id != s.id, "もう1本書ける（id は別）")
	check_eq(GameState.item_count("blank_scroll"), 0, "白紙の巻物が尽きる")
	check_eq(GameState.item_count("brush_ink"), 1, "筆と墨はあと1つ")
	GameState.load_game()
	check_eq(GameState.scrolls.size(), 2, "オートセーブされている")


func test_write_request_scroll_refusals_consume_nothing() -> void:
	GameState.add_item("blank_scroll", 1)
	var r := Items.write_request_scroll("依頼")
	check(not r.ok and "筆と墨がありません" in str(r.reason), "筆と墨が無いと書けない: %s" % r.reason)
	check_eq(GameState.item_count("blank_scroll"), 1, "白紙の巻物は減らない")
	check_eq(GameState.scrolls.size(), 0, "巻物はできない")
	GameState.add_item("brush_ink", 1)
	for bad in ["", "   ", "\n\n", "　　\n"]:
		r = Items.write_request_scroll(bad)
		check(not r.ok and "書いてください" in str(r.reason), "空欄は不可: %s" % r.reason)
	check_eq(GameState.item_count("blank_scroll"), 1, "空欄では減らない")
	check_eq(GameState.item_count("brush_ink"), 1, "空欄では筆と墨も減らない")
	r = Items.write_request_scroll("あ".repeat(Items.PROMPT_MAX_LENGTH + 1))
	check(not r.ok and "長すぎます" in str(r.reason), "長すぎると不可: %s" % r.reason)
	check_eq(GameState.item_count("blank_scroll"), 1, "長すぎても減らない")
	r = Items.write_request_scroll("あ".repeat(Items.PROMPT_MAX_LENGTH))
	check(r.ok, "上限ちょうどは書ける")
	GameState.remove_item("brush_ink", GameState.item_count("brush_ink"))
	GameState.add_item("blank_scroll", 1)
	GameState.add_item("brush_ink", 1)
	GameState.remove_item("blank_scroll", 1)
	r = Items.write_request_scroll("白紙なし")
	check(not r.ok and "白紙の巻物がありません" in str(r.reason), "白紙の巻物が無いと書けない: %s" % r.reason)


func test_title_from_first_line() -> void:
	check_eq(Items.make_title("\n\n  一行目  \n二行目"), "一行目", "空行は飛ばして1行目")
	var long := "あ".repeat(40)
	var t := Items.make_title(long)
	check_eq(t.length(), Items.TITLE_MAX_LENGTH + 1, "長い題は切って「…」を足す")
	check(t.ends_with("…"), "…で終わる")
	check_eq(Items.validate_prompt("a\r\nb").prompt, "a\nb", "改行コードは \\n にそろう")


func test_writer_ui_cancel_confirm_and_empty() -> void:
	await _start_main()
	GameState.add_item("blank_scroll", 1)
	GameState.add_item("brush_ink", 1)
	var results: Array = []
	# キャンセル：何も消費しない
	var cb := func(r: Dictionary) -> void: results.append(r)
	_run_use_blank(cb)
	await wait_until(func() -> bool: return ui.scroll_writer.is_open(), 2.0, "書く画面が開く")
	check(EventBus.is_modal_open(), "モーダルになる")
	ui.scroll_writer.cancel()
	await wait_until(func() -> bool: return results.size() == 1, 2.0, "キャンセルで戻る")
	check(results[0].get("cancelled", false), "キャンセルとして戻る")
	check_eq(GameState.item_count("blank_scroll"), 1, "キャンセルでは白紙の巻物は減らない")
	check_eq(GameState.item_count("brush_ink"), 1, "キャンセルでは筆と墨も減らない")
	check_eq(GameState.scrolls.size(), 0, "巻物はできない")
	check(not EventBus.is_modal_open(), "閉じるとモーダルが外れる")
	# 空欄は確定できず、画面は開いたまま
	_run_use_blank(cb)
	await wait_until(func() -> bool: return ui.scroll_writer.is_open(), 2.0, "もう一度開く")
	check(not ui.scroll_writer.submit_text("  \n "), "空欄は確定できない")
	check("書いてください" in ui.scroll_writer.get_error_text(), "理由が出る: %s" % ui.scroll_writer.get_error_text())
	check(ui.scroll_writer.is_open(), "開いたまま")
	check(not ui.scroll_writer.submit_text("あ".repeat(Items.PROMPT_MAX_LENGTH + 1)), "長すぎると確定できない")
	check("長すぎます" in ui.scroll_writer.get_error_text(), "理由が出る: %s" % ui.scroll_writer.get_error_text())
	check_eq(GameState.item_count("blank_scroll"), 1, "不正な確定では減らない")
	# 確定
	check(ui.scroll_writer.submit_text("町の街灯を直して\n夜でも明るく"), "確定できる")
	await wait_until(func() -> bool: return results.size() == 2, 2.0, "確定で戻る")
	check(results[1].get("ok", false), "巻物ができる")
	check_eq(GameState.item_count("blank_scroll"), 0, "白紙の巻物を消費")
	check_eq(GameState.item_count("brush_ink"), 0, "筆と墨を消費")
	check_eq(GameState.scrolls.size(), 1, "依頼の巻物ができる")
	check_eq(GameState.scrolls[0].title, "町の街灯を直して", "題は1行目")


func _run_use_blank(cb: Callable) -> void:
	var r: Dictionary = await Items.use_blank_scroll(ui)
	cb.call(r)


# ---------------------------------------------------------------- 所持品 UI

func test_inventory_ui_lists_stacks_and_scrolls() -> void:
	await _start_main()
	var inv: Control = ui.inventory
	GameState.gold = 33
	inv.open()
	check(inv.is_open() and EventBus.is_modal_open(), "所持品が開く（モーダル）")
	check_eq(inv.get_row_keys().size(), 0, "何も持っていなければ空")
	inv.close_inventory()
	GameState.add_item("brush_ink", 3)
	GameState.add_item("return_scroll", 2)
	GameState.add_scroll({"item_id": "request_scroll", "title": "街灯を直す", "prompt": "街灯を直してください。\n2行目の詳細。", "created_at": 1700000000})
	GameState.add_scroll({"item_id": "request_scroll", "title": "別の依頼", "prompt": "別の本文"})
	GameState.add_scroll({"item_id": "result_scroll", "title": "街灯の成果", "task_id": "t-xyz"})
	inv.open()
	check("33 G" in inv.get_gold_text(), "所持金が出る: %s" % inv.get_gold_text())
	var keys: Array = inv.get_row_keys()
	check_eq(keys.size(), 5, "道具2種＋巻物3つ（巻物は1つずつ）")
	check("×3" in inv.get_row_text("stack:brush_ink"), "重ねて持つ道具は数で出る: %s" % inv.get_row_text("stack:brush_ink"))
	check("×2" in inv.get_row_text("stack:return_scroll"), "帰還の巻物は ×2")
	var scroll_keys := keys.filter(func(k: String) -> bool: return k.begins_with("scroll:"))
	check_eq(scroll_keys.size(), 3, "巻物は1枚ずつ別の行")
	inv.select(scroll_keys[0])
	check("街灯を直す" in inv.get_row_text(scroll_keys[0]), "題が出る: %s" % inv.get_row_text(scroll_keys[0]))
	check("街灯を直してください。\n2行目の詳細。" in inv.get_detail_text(), "中身（本文）を読める: %s" % inv.get_detail_text())
	inv.select(scroll_keys[2])
	check("t-xyz" in inv.get_detail_text(), "完成した巻物は task_id を見せられる: %s" % inv.get_detail_text())
	inv.select("stack:brush_ink")
	check("筆と墨" in inv.get_detail_text(), "道具の説明が出る")
	# 開いたまま持ち物が変わると並びも変わる
	GameState.add_item("blank_scroll", 1)
	check("stack:blank_scroll" in inv.get_row_keys(), "持ち物の変化が反映される")
	# I キーで閉じる
	var ev := InputEventAction.new()
	ev.action = "inventory"
	ev.pressed = true
	inv._unhandled_input(ev)
	check(not inv.is_open(), "I キーで閉じる")
	inv._unhandled_input(ev)
	check(inv.is_open(), "I キーで開く")
	inv.close_inventory()
	# 会話中は I キーで開かない
	ui.dialogue.show_lines("テスト", ["会話中"])
	inv._unhandled_input(ev)
	check(not inv.is_open(), "会話中は開かない")
	ui.close_all()


func test_inventory_ui_use_return_scroll() -> void:
	await _start_main()
	check(await SceneRouter.change_area("town", "from_home"), "町へ")
	GameState.add_item("return_scroll", 1)
	var inv: Control = ui.inventory
	inv.open()
	inv.select("stack:return_scroll")
	inv.use_selected()   # 閉じて、使って、家へ移動する（await しない：移動の完了を待つ）
	await wait_until(func() -> bool: return SceneRouter.current_area_id == "home_interior" and not SceneRouter.busy, 5.0, "自宅へ移動する")
	check(not inv.is_open(), "家へ戻ったあとは所持品を閉じたまま")
	check_eq(GameState.item_count("return_scroll"), 0, "消費された")
	check(not EventBus.is_modal_open(), "動ける")
	# 持っていない状態で使うと、理由が所持品に出る
	inv.open()
	check(not inv.get_row_keys().has("stack:return_scroll"), "使い切ったら並ばない")
	inv.close_inventory()


func test_inventory_ui_write_scroll_flow() -> void:
	await _start_main()
	var inv: Control = ui.inventory
	# 筆と墨が無いと理由が出る
	GameState.add_item("blank_scroll", 1)
	inv.open()
	inv.select("stack:blank_scroll")
	inv.use_selected()
	await wait_until(func() -> bool: return inv.is_open() and "筆と墨がありません" in inv.get_message(), 3.0, "筆と墨が無い理由が出る")
	check(not ui.scroll_writer.is_open(), "書く画面は開かない")
	check_eq(GameState.item_count("blank_scroll"), 1, "消費されない")
	# 筆と墨を足すと書く画面が開き、確定で依頼の巻物ができて所持品に戻る
	GameState.add_item("brush_ink", 1)
	inv.select("stack:blank_scroll")
	inv.use_selected()
	await wait_until(func() -> bool: return ui.scroll_writer.is_open(), 3.0, "書く画面が開く")
	check(not inv.is_open(), "書いている間は所持品は閉じている")
	check(ui.scroll_writer.submit_text("README を書き直す\n手順を最新にしてほしい"), "確定")
	await wait_until(func() -> bool: return inv.is_open(), 3.0, "所持品に戻る")
	check_eq(GameState.scrolls.size(), 1, "依頼の巻物ができた")
	check_eq(inv.selected_key, "scroll:" + str(GameState.scrolls[0].id), "できた巻物が選ばれている")
	check("手順を最新にしてほしい" in inv.get_detail_text(), "所持品から中身を読める: %s" % inv.get_detail_text())
	check_eq(GameState.item_count("blank_scroll"), 0, "白紙の巻物は消費された")
	inv.close_inventory()


# ---------------------------------------------------------------- 通し

func test_full_flow_wakeup_to_return_scroll() -> void:
	await _start_main(false)
	var home: Node3D = SceneRouter.current_area

	# 1. 目覚めの演出（最後まで読む）
	check(home.wakeup_active, "目覚めの演出から始まる")
	var deadline := Time.get_ticks_msec() + 15000
	while home.wakeup_active and Time.get_ticks_msec() < deadline:
		if ui.dialogue.is_open():
			ui.dialogue.advance()
		await frames(1)
	check(not home.wakeup_active, "演出が終わる")

	# 2. 机：勉強机で 100G
	await physics_frames(4)
	check(player.find_interact_target() == home.study_desk, "ベッドの横の勉強机を調べられる")
	player.interact_target.interact(player)
	check_eq(GameState.gold, 100, "100G をもらう")
	await _advance_dialogue()

	# 3. キッチンの机で白紙の巻物 ×2
	player.global_position = home.kitchen_desk.global_position + Vector3(0, 0.1, 1.0)
	await physics_frames(4)
	check(player.find_interact_target() == home.kitchen_desk, "キッチンの机を調べられる")
	player.interact_target.interact(player)
	check_eq(GameState.item_count("blank_scroll"), 2, "白紙の巻物 ×2")
	await _advance_dialogue()
	check(not player.find_interact_target() == null, "（机はもらったあとも調べられる）")

	# 4. 外で黒猫と話して名前を決める
	check(await SceneRouter.change_area("home_exterior", "from_home"), "庭へ")
	var cat: Node3D = SceneRouter.current_area.cat
	cat.start_conversation()
	await _advance_dialogue()
	check(ui.name_input.is_open(), "名前入力が開く")
	check(ui.name_input.submit_text("ミナ"), "名前を決める")
	await _advance_dialogue()
	await wait_until(func() -> bool: return not cat.talking, 3.0, "会話が終わる")
	check_eq(GameState.player_name, "ミナ", "名前が決まる")
	check_eq(GameState.gold, 100, "名前を決めてもお金は変わらない")

	# 5. 町で筆と墨を買う
	SceneRouter.current_area.town_exit.trigger()
	await wait_until(func() -> bool: return SceneRouter.current_area_id == "town" and not SceneRouter.busy, 5.0, "町へ")
	var keeper: Node3D = SceneRouter.current_area.shopkeeper
	player.global_position = Vector3(-7.4, 0.1, 1.5)
	await physics_frames(4)
	check(player.find_interact_target() == keeper, "道具屋の店主を調べられる")
	keeper.interact(player)
	await _advance_dialogue()
	await wait_until(func() -> bool: return ui.shop.is_open(), 3.0, "ショップが開く")
	check(ui.shop.buy("brush_ink").ok, "筆と墨を買う")
	check_eq(GameState.gold, 96, "100 - 4 = 96G")
	check(ui.shop.buy("return_scroll").ok, "帰還の巻物も買う")
	check_eq(GameState.gold, 86, "96 - 10 = 86G")
	ui.shop.close_shop()

	# 6. 所持品から白紙の巻物を使って依頼を書く
	var inv: Control = ui.inventory
	check(inv.can_open_now(), "所持品を開ける")
	inv.open()
	inv.select("stack:blank_scroll")
	check("白紙の巻物" in inv.get_detail_text(), "白紙の巻物を選べる")
	inv.use_selected()
	await wait_until(func() -> bool: return ui.scroll_writer.is_open(), 3.0, "書く画面が開く")
	check(ui.scroll_writer.submit_text("掲示板の文字化けを直してください。\n再現手順も書いてください。"), "依頼を書いて確定")
	await wait_until(func() -> bool: return inv.is_open(), 3.0, "所持品に戻る")
	check_eq(GameState.item_count("blank_scroll"), 1, "白紙の巻物は残り1枚")
	check_eq(GameState.item_count("brush_ink"), 0, "筆と墨は使い切った")
	check_eq(GameState.scrolls.size(), 1, "依頼の巻物ができた")
	check_eq(GameState.scrolls[0].title, "掲示板の文字化けを直してください。", "題は1行目")

	# 7. 帰還の巻物で家へ
	inv.select("stack:return_scroll")
	inv.use_selected()
	await wait_until(func() -> bool: return SceneRouter.current_area_id == "home_interior" and not SceneRouter.busy, 5.0, "自宅へ戻る")
	check_eq(GameState.item_count("return_scroll"), 0, "帰還の巻物を消費")
	check(player.global_position.y < 0.5, "自宅1階にいる")
	check(not SceneRouter.current_area.wakeup_active, "戻っても目覚めの演出は出ない")
	check(not EventBus.is_modal_open(), "動ける")

	# 8. 全部セーブされている
	var saved := read_save(GameState.save_path)
	check_eq(int(saved.get("schema_version", -1)), 5, "v5 で保存")
	check_eq(int(saved.get("gold", -1)), 86, "所持金が保存されている")
	check_eq((saved.get("scrolls", []) as Array).size(), 1, "依頼の巻物が保存されている")
	GameState.load_game()
	check_eq(GameState.scrolls.size(), 1, "ロードしても巻物が残る")
	check_eq(GameState.item_count("blank_scroll"), 1, "ロードしても白紙の巻物が残る")
