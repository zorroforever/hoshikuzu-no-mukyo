extends "res://tests/test_case.gd"
## EXP・レベルアップ、セーブ／ロード、名前のバリデーション。

var _levels: Array[int] = []


func _on_level_up(lv: int) -> void:
	_levels.append(lv)


func before_each() -> void:
	_levels.clear()
	GameState.level_up.connect(_on_level_up)


func after_each() -> void:
	GameState.level_up.disconnect(_on_level_up)


func test_exp_required_is_one_function() -> void:
	check_eq(GameState.exp_required(1), 100, "Lv1→2 の必要EXP")
	check_eq(GameState.exp_required(4), 400, "Lv4→5 の必要EXP")


func test_level_up_once_with_carry_over() -> void:
	var gained := GameState.add_exp(150)
	check_eq(gained, 1, "上がったレベル数")
	check_eq(GameState.level, 2, "レベル")
	check_eq(GameState.exp, 50, "繰り越しEXP")
	check_eq(_levels, [2] as Array[int], "level_up シグナル")


func test_level_up_multiple_levels_at_once() -> void:
	# 100 + 200 + 300 + 400 = 1000 → Lv5 ちょうど、+50 余り
	var gained := GameState.add_exp(1050)
	check_eq(gained, 4, "一度に上がったレベル数")
	check_eq(GameState.level, 5, "レベル")
	check_eq(GameState.exp, 50, "余りEXP")
	check_eq(_levels, [2, 3, 4, 5] as Array[int], "level_up が段階ごとに出る")


func test_no_level_up_below_threshold() -> void:
	check_eq(GameState.add_exp(99), 0, "レベルは上がらない")
	check_eq(GameState.level, 1, "Lv1 のまま")
	check_eq(GameState.add_exp(0), 0, "0 は無視")
	check_eq(GameState.add_exp(-5), 0, "負の値は無視")
	check_eq(GameState.exp, 99, "EXP")


func test_save_load_roundtrip() -> void:
	GameState.set_player_name("ミナ")
	GameState.add_exp(250)
	GameState.add_gold(77)
	GameState.set_flag("tutorial_done", true)
	GameState.set_flag("quest_done:q_street_lamp", 2)
	check(GameState.save_game(), "セーブできる")
	var saved := read_save(GameState.save_path)
	check_eq(int(saved.get("schema_version", -1)), GameState.SCHEMA_VERSION, "schema_version が保存される")
	GameState.reset_state()
	check_eq(GameState.player_name, "", "リセットされる")
	check(GameState.load_game(), "ロードできる")
	check_eq(GameState.player_name, "ミナ", "名前")
	check_eq(GameState.level, 2, "レベル")
	check_eq(GameState.exp, 150, "EXP")
	check_eq(GameState.gold, 77, "ゴールド")
	check_eq(GameState.get_flag("tutorial_done"), true, "フラグ")
	check_eq(int(GameState.get_flag("quest_done:q_street_lamp", 0)), 2, "数値フラグ")


func test_load_without_schema_version_and_corrupt_save() -> void:
	var f := FileAccess.open(GameState.save_path, FileAccess.WRITE)
	f.store_string('{"player_name": "むかし", "level": 3, "exp": 10, "gold": 5, "flags": {}}')
	f.close()
	check(GameState.load_game(), "schema_version の無い古いセーブも読める")
	check_eq(GameState.level, 3, "古いセーブのレベル")
	f = FileAccess.open(GameState.save_path, FileAccess.WRITE)
	f.store_string("{ これは壊れたセーブ")
	f.close()
	check(not GameState.load_game(), "壊れたセーブは false")
	check_eq(GameState.level, 1, "壊れたセーブなら初期状態")
	check_eq(GameState.player_name, "", "壊れたセーブなら名前なし")


func test_name_validation() -> void:
	var cases := [
		["", false, ""],
		["   ", false, ""],
		["　　", false, ""],
		["ミナ", true, "ミナ"],
		["  ミナ  ", true, "ミナ"],
		["　ほしくず　", true, "ほしくず"],
		[" a b ", true, "a b"],
		["あいうえおかきくけこさし", true, "あいうえおかきくけこさし"],
		["あいうえおかきくけこさしす", false, ""],
		["abcdefghijkl", true, "abcdefghijkl"],
		["abcdefghijklm", false, ""],
		["ミ\u0007ナ", false, ""],
	]
	for c in cases:
		var r := GameState.validate_name(c[0])
		check_eq(r.ok, c[1], "validate_name(%s) の可否" % JSON.stringify(c[0]))
		if c[1]:
			check_eq(r.name, c[2], "validate_name(%s) の正規化" % JSON.stringify(c[0]))
		else:
			check(str(r.error) != "", "不可のときは理由がある: %s" % JSON.stringify(c[0]))
	check(not GameState.set_player_name("   "), "空の名前は設定できない")
	check_eq(GameState.player_name, "", "名前は変わらない")
	check(GameState.set_player_name(" ミナ "), "正しい名前は設定できる")
	check_eq(GameState.player_name, "ミナ", "前後の空白を削って設定")


func test_rewarded_tasks_roundtrip_and_cap() -> void:
	GameState.mark_rewarded("t-a")
	GameState.mark_rewarded("t-a")
	check_eq(GameState.rewarded_tasks, ["t-a"] as Array[String], "同じ id は1回だけ記録")
	for i in GameState.MAX_REWARDED_TASKS + 20:
		GameState.mark_rewarded("t-%d" % i)
	check_eq(GameState.rewarded_tasks.size(), GameState.MAX_REWARDED_TASKS, "件数に上限がある")
	check(not GameState.has_rewarded("t-a"), "古いものから捨てられる")
	check(GameState.has_rewarded("t-%d" % (GameState.MAX_REWARDED_TASKS + 19)), "新しいものは残る")
	check(GameState.save_game(), "セーブできる")
	var last := GameState.rewarded_tasks[-1]
	GameState.reset_state()
	check(GameState.load_game(), "ロードできる")
	check(GameState.has_rewarded(last), "付与済み id がセーブをまたいで残る")
	check_eq(GameState.rewarded_tasks.size(), GameState.MAX_REWARDED_TASKS, "ロード後も件数は同じ")


func test_migration_chain_v0_v1_to_current() -> void:
	# v1 のセーブ（rewarded_tasks なし）
	var f := FileAccess.open(GameState.save_path, FileAccess.WRITE)
	f.store_string('{"schema_version": 1, "player_name": "ミナ", "level": 4, "exp": 7, "gold": 9, "flags": {"tutorial_done": true}}')
	f.close()
	check(GameState.load_game(), "v1 のセーブを読める")
	check_eq(GameState.level, 4, "レベルが残る")
	check_eq(GameState.rewarded_tasks.size(), 0, "rewarded_tasks は空で始まる")
	GameState.mark_rewarded("x-1")
	GameState.save_game()
	check_eq(int(read_save(GameState.save_path).get("schema_version", -1)), GameState.SCHEMA_VERSION, "保存すると現行の版")
	# v0（schema_version なし）→ 現行
	f = FileAccess.open(GameState.save_path, FileAccess.WRITE)
	f.store_string('{"player_name": "むかし", "level": 2, "exp": 1, "gold": 3}')
	f.close()
	check(GameState.load_game(), "v0 のセーブを読める")
	check_eq(GameState.player_name, "むかし", "v0 の名前")
	check_eq(GameState.rewarded_tasks.size(), 0, "v0 でも rewarded_tasks は空")
	# 壊れた値は無視される
	f = FileAccess.open(GameState.save_path, FileAccess.WRITE)
	f.store_string('{"schema_version": 2, "rewarded_tasks": "壊れている", "level": 1}')
	f.close()
	check(GameState.load_game(), "壊れた rewarded_tasks でも読める")
	check_eq(GameState.rewarded_tasks.size(), 0, "壊れた値は空として扱う")
