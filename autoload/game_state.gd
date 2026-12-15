extends Node
## プレイヤーの永続状態とセーブ／ロード。
##
## セーブ形式（user://save.json）:
##   { "schema_version": 4, "player_name": "", "level": 1, "exp": 0, "gold": 0, "flags": {},
##     "rewarded_tasks": [], "items": {}, "scrolls": [], "npcs": {}, "world_time": 0.0 }
## rewarded_tasks は報酬を付与済みのタスク id（新しいものが後ろ。上限 MAX_REWARDED_TASKS）。
## Hub の result が再接続や再起動をまたいで再送されても、報酬を二重に付与しないために使う。
## 所持品（v3）：
##   items   重ねて持つ道具の数 { item_id: 個数 }（0 個の項目は持たない）
##   scrolls 1つずつ中身をもつ巻物の配列。各要素は { "id", "item_id", ... }。
##           item_id は "request_scroll"（title, prompt, created_at）や、後のフェーズの
##           "result_scroll"（task_id など）。知らないキーもそのまま保存・復元する。
## ワールド（v4）：
##   npcs       ヒロインごとの NpcRecord { npc_id: { area_id, pos, mode, route, met, ... } }
##              （中身の形と意味は NpcDirector が決める。ここでは辞書のまま保存・復元する）
##   world_time ワールド時計の秒（画面外の移動の到着時刻などに使う）
## Hub のタスク状態は保存しない（再接続で Hub から取り直す）。
## 売買や使う処理は Items（autoload/items.gd）が担う。
## exp は「現在のレベル内での経験値」。必要量は exp_required() だけで決まる。
## 将来スキーマを変えるときは SCHEMA_VERSION を上げ、_migrate_step() に「N → N+1」の変換を足す
## （古いセーブは版を1つずつ順に変換して現行にする）。

signal level_up(new_level: int)
signal stats_changed
signal name_changed(new_name: String)
## 所持品（items / scrolls）が変わった。
signal inventory_changed
## セーブの読み込み・初期化でワールド状態（npcs / world_time）が入れ替わった。NpcDirector が受け取る。
signal world_loaded

const SCHEMA_VERSION := 5
const DEFAULT_SAVE_PATH := "user://save.json"
const NAME_MAX_LENGTH := 12
const MAX_LEVEL := 99
## 付与済みタスク id を覚えておく件数の上限（古いものから捨てる）。
const MAX_REWARDED_TASKS := 200
## 重ねて持てる数の既定の上限（道具ごとの上限は data/items.json の max_stack）。
const MAX_STACK := 99
## 持てる巻物（個体）の数の上限。
const MAX_SCROLLS := 200
## 保存する NpcRecord の数の上限。
const MAX_NPCS := 32
## 保存する進行中クエスト・履歴の件数の上限（受注の上限そのものは data/quests.json の max_active）。
const MAX_SAVED_QUESTS := 50
const MAX_SAVED_HISTORY := 500

var save_path: String = DEFAULT_SAVE_PATH
var player_name: String = ""
var level: int = 1
var exp: int = 0
var gold: int = 0
var flags: Dictionary = {}
var rewarded_tasks: Array[String] = []
var items: Dictionary = {}                 # item_id -> 個数（重ねて持つ道具）
var scrolls: Array[Dictionary] = []        # 1つずつ中身をもつ巻物
var npcs: Dictionary = {}                  # npc_id -> NpcRecord（辞書）
var world_time: float = 0.0                # ワールド時計（秒）
var quests: Array[Dictionary] = []         # 進行中のクエスト（掲示板で受注したもの。中身は QuestManager が決める）
var quest_history: Array[Dictionary] = []  # 終わったクエスト（達成・破棄。新しいものが後ろ）
var quest_seq: int = 0                     # クエスト id の連番


func _ready() -> void:
	var args := OS.get_cmdline_user_args()
	for a in args:
		if a.begins_with("--save="):
			save_path = a.substr("--save=".length())
	if "--new-game" in args:
		delete_save()
		print("[GameState] --new-game: セーブを消して最初から始めます (%s)" % save_path)
	load_game()


# ---------------------------------------------------------------- レベル

## レベル level から次のレベルに上がるのに必要な EXP。必要量の定義はこの関数だけ。
static func exp_required(lv: int) -> int:
	return 100 * maxi(lv, 1)


## EXP を加算し、必要量を超えた分だけ連続でレベルアップする。上がったレベル数を返す。
func add_exp(amount: int) -> int:
	if amount <= 0:
		return 0
	exp += amount
	var gained := 0
	while level < MAX_LEVEL and exp >= exp_required(level):
		exp -= exp_required(level)
		level += 1
		gained += 1
		level_up.emit(level)
	if level >= MAX_LEVEL:
		exp = mini(exp, exp_required(level) - 1)
	stats_changed.emit()
	return gained


func add_gold(amount: int) -> void:
	gold = maxi(gold + amount, 0)
	stats_changed.emit()


# ---------------------------------------------------------------- 名前

## 名前を検証する。戻り値: { "ok": bool, "name": 正規化後の名前, "error": 理由 }
static func validate_name(raw: String) -> Dictionary:
	var nm := _strip_all_spaces(raw)
	if nm.is_empty():
		return {"ok": false, "name": "", "error": "名前を入力してください。"}
	if nm.length() > NAME_MAX_LENGTH:
		return {"ok": false, "name": nm, "error": "名前は%d文字以内にしてください（いま%d文字）。" % [NAME_MAX_LENGTH, nm.length()]}
	for i in nm.length():
		var c := nm.unicode_at(i)
		if c < 0x20 or c == 0x7f:
			return {"ok": false, "name": nm, "error": "使えない文字が含まれています。"}
	return {"ok": true, "name": nm, "error": ""}


## 前後の空白（全角スペースを含む）を削る。
static func _strip_all_spaces(s: String) -> String:
	var spaces := [0x20, 0x09, 0x0a, 0x0d, 0x3000, 0xa0]
	var start := 0
	var end := s.length()
	while start < end and s.unicode_at(start) in spaces:
		start += 1
	while end > start and s.unicode_at(end - 1) in spaces:
		end -= 1
	return s.substr(start, end - start)


## 検証してから名前を設定する。成功したら true。
func set_player_name(raw: String) -> bool:
	var r := validate_name(raw)
	if not r.ok:
		return false
	player_name = r.name
	name_changed.emit(player_name)
	stats_changed.emit()
	return true


func has_name() -> bool:
	return not player_name.is_empty()


# ---------------------------------------------------------------- フラグ

func set_flag(flag: String, value: Variant = true) -> void:
	flags[flag] = value
	EventBus.flag_changed.emit(flag, value)


## このタスクの報酬は付与済みか。
func has_rewarded(task_id: String) -> bool:
	return task_id in rewarded_tasks


## 報酬を付与したタスクとして記録する（上限を超えたら古いものから捨てる）。
func mark_rewarded(task_id: String) -> void:
	if task_id == "" or task_id in rewarded_tasks:
		return
	rewarded_tasks.append(task_id)
	while rewarded_tasks.size() > MAX_REWARDED_TASKS:
		rewarded_tasks.pop_front()


func get_flag(flag: String, default: Variant = false) -> Variant:
	return flags.get(flag, default)

# ---------------------------------------------------------------- 所持品

func item_count(item_id: String) -> int:
	return int(items.get(item_id, 0))


## 道具を n 個足す（上限 cap まで）。実際に足した数を返す。
func add_item(item_id: String, n := 1, cap := MAX_STACK) -> int:
	if item_id == "" or n <= 0:
		return 0
	var have := item_count(item_id)
	var added := clampi(cap - have, 0, n)
	if added > 0:
		items[item_id] = have + added
		inventory_changed.emit()
	return added


## 道具を n 個減らす。足りなければ何も減らさず false。
func remove_item(item_id: String, n := 1) -> bool:
	if n <= 0 or item_count(item_id) < n:
		return false
	var left := item_count(item_id) - n
	if left <= 0:
		items.erase(item_id)
	else:
		items[item_id] = left
	inventory_changed.emit()
	return true


## 巻物（個体）を足す。id が無い・重複しているときは新しい id を振る。足した個体を返す（満杯なら空）。
func add_scroll(scroll: Dictionary) -> Dictionary:
	if scrolls.size() >= MAX_SCROLLS:
		return {}
	var s := scroll.duplicate(true)
	var sid := str(s.get("id", ""))
	if sid == "" or get_scroll(sid).size() > 0:
		sid = new_scroll_id()
	s["id"] = sid
	if str(s.get("item_id", "")) == "":
		s["item_id"] = "request_scroll"
	scrolls.append(s)
	inventory_changed.emit()
	return s


func get_scroll(scroll_id: String) -> Dictionary:
	for s in scrolls:
		if str(s.get("id", "")) == scroll_id:
			return s
	return {}


func remove_scroll(scroll_id: String) -> bool:
	for i in scrolls.size():
		if str(scrolls[i].get("id", "")) == scroll_id:
			scrolls.remove_at(i)
			inventory_changed.emit()
			return true
	return false


func new_scroll_id() -> String:
	var rng := RandomNumberGenerator.new()
	rng.randomize()
	var id := ""
	while id == "" or get_scroll(id).size() > 0:
		id = "sc-%d-%04x" % [int(Time.get_unix_time_from_system()), rng.randi() & 0xffff]
	return id


## セーブから読んだ道具の個数を整える（不正な値は捨てる）。
func _load_items(raw: Variant) -> void:
	items = {}
	if not (raw is Dictionary):
		return
	for k in raw:
		var n := int(raw[k]) if (raw[k] is int or raw[k] is float) else 0
		if str(k) != "" and n > 0:
			items[str(k)] = mini(n, 9999)


func _load_scrolls(raw: Variant) -> void:
	scrolls = []
	if not (raw is Array):
		return
	for v in raw:
		if v is Dictionary and scrolls.size() < MAX_SCROLLS:
			var s: Dictionary = (v as Dictionary).duplicate(true)
			var sid := str(s.get("id", ""))
			if sid == "" or get_scroll(sid).size() > 0:
				s["id"] = new_scroll_id()
			if str(s.get("item_id", "")) == "":
				s["item_id"] = "request_scroll"
			scrolls.append(s)


## セーブから読んだクエストの一覧を整える（辞書で id と type を持つものだけ残す。id の重複は後ろを捨てる）。
func _load_quest_list(raw: Variant, limit: int, seen: Dictionary) -> Array[Dictionary]:
	var out: Array[Dictionary] = []
	if not (raw is Array):
		return out
	for e in raw:
		if not (e is Dictionary):
			continue
		var q: Dictionary = (e as Dictionary).duplicate(true)
		var qid := str(q.get("id", ""))
		if qid == "" or str(q.get("type", "")) == "" or seen.has(qid) or out.size() >= limit:
			continue
		seen[qid] = true
		out.append(q)
	return out


## セーブから読んだ NpcRecord を整える（辞書以外は捨てる。中身は NpcDirector が正規化する）。
func _load_npcs(raw: Variant) -> void:
	npcs = {}
	if not (raw is Dictionary):
		return
	for k in raw:
		if str(k) != "" and raw[k] is Dictionary and npcs.size() < MAX_NPCS:
			npcs[str(k)] = (raw[k] as Dictionary).duplicate(true)


# ---------------------------------------------------------------- セーブ／ロード

func to_dict() -> Dictionary:
	return {
		"schema_version": SCHEMA_VERSION,
		"player_name": player_name,
		"level": level,
		"exp": exp,
		"gold": gold,
		"flags": flags.duplicate(true),
		"rewarded_tasks": rewarded_tasks.duplicate(),
		"items": items.duplicate(),
		"scrolls": scrolls.duplicate(true),
		"npcs": npcs.duplicate(true),
		"world_time": world_time,
		"quests": quests.duplicate(true),
		"quest_history": quest_history.duplicate(true),
		"quest_seq": quest_seq,
	}


func from_dict(d: Dictionary) -> void:
	d = _migrate(d)
	player_name = str(d.get("player_name", ""))
	level = clampi(int(d.get("level", 1)), 1, MAX_LEVEL)
	exp = maxi(int(d.get("exp", 0)), 0)
	gold = maxi(int(d.get("gold", 0)), 0)
	var f: Variant = d.get("flags", {})
	flags = (f as Dictionary).duplicate(true) if f is Dictionary else {}
	rewarded_tasks = []
	var rt: Variant = d.get("rewarded_tasks", [])
	if rt is Array:
		for id in rt:
			mark_rewarded(str(id))
	_load_items(d.get("items", {}))
	_load_scrolls(d.get("scrolls", []))
	_load_npcs(d.get("npcs", {}))
	var wt: Variant = d.get("world_time", 0.0)
	world_time = maxf(float(wt), 0.0) if (wt is int or wt is float) else 0.0
	var seen := {}
	quests = _load_quest_list(d.get("quests", []), MAX_SAVED_QUESTS, seen)
	quest_history = _load_quest_list(d.get("quest_history", []), MAX_SAVED_HISTORY, seen)
	var seq := maxi(int(d.get("quest_seq", 0)), 0)
	for q in quests + quest_history:
		var qid := str(q.id)
		if qid.begins_with("q") and qid.substr(1).is_valid_int():
			seq = maxi(seq, int(qid.substr(1)))
	quest_seq = seq
	stats_changed.emit()
	inventory_changed.emit()
	name_changed.emit(player_name)
	world_loaded.emit()


## 古いスキーマのセーブを現在の形に変換する（版を1つずつ順に上げる）。
func _migrate(d: Dictionary) -> Dictionary:
	var v := int(d.get("schema_version", 0))
	if v > SCHEMA_VERSION:
		push_warning("[GameState] 新しいバージョンのセーブです (v%d)。読める範囲で読み込みます。" % v)
		return d
	d = d.duplicate(true)
	while v < SCHEMA_VERSION:
		d = _migrate_step(v, d)
		v += 1
		d["schema_version"] = v
	return d


## 版 from_version のセーブを from_version + 1 の形にする。
func _migrate_step(from_version: int, d: Dictionary) -> Dictionary:
	match from_version:
		0:
			pass  # v0 → v1: schema_version が無いだけで中身は同じ。
		1:
			# v1 → v2: 付与済みタスク id のリストを足す。
			if not d.has("rewarded_tasks"):
				d["rewarded_tasks"] = []
		2:
			# v2 → v3: 所持品（道具の個数と、巻物の個体）を足す。
			if not d.has("items"):
				d["items"] = {}
			if not d.has("scrolls"):
				d["scrolls"] = []
		3:
			# v3 → v4: ワールド状態（ヒロインの NpcRecord とワールド時計）を足す。
			if not d.has("npcs"):
				d["npcs"] = {}
			if not d.has("world_time"):
				d["world_time"] = 0.0
		4:
			# v4 → v5: 掲示板のクエスト（進行中と履歴）を足す。以前のクエストは進行状況を保存していないので空から始める。
			if not d.has("quests"):
				d["quests"] = []
			if not d.has("quest_history"):
				d["quest_history"] = []
			if not d.has("quest_seq"):
				d["quest_seq"] = 0
		_:
			push_warning("[GameState] 未知の版からの移行です: %d" % from_version)
	return d


func save_game() -> bool:
	var f := FileAccess.open(save_path, FileAccess.WRITE)
	if f == null:
		push_warning("[GameState] セーブに失敗しました: %s (%s)" % [save_path, error_string(FileAccess.get_open_error())])
		return false
	f.store_string(JSON.stringify(to_dict(), "  "))
	f.close()
	return true


## セーブを読み込む。ファイルが無いか壊れていれば初期状態にして false を返す。
func load_game() -> bool:
	reset_state()
	if not FileAccess.file_exists(save_path):
		return false
	var text := FileAccess.get_file_as_string(save_path)
	var json := JSON.new()
	if json.parse(text) != OK or not (json.data is Dictionary):
		push_warning("[GameState] セーブが壊れているため初期状態で始めます: %s" % save_path)
		return false
	from_dict(json.data)
	return true


func has_save() -> bool:
	return FileAccess.file_exists(save_path)


func delete_save() -> void:
	if FileAccess.file_exists(save_path):
		DirAccess.remove_absolute(ProjectSettings.globalize_path(save_path))


func reset_state() -> void:
	player_name = ""
	level = 1
	exp = 0
	gold = 0
	flags = {}
	rewarded_tasks = []
	items = {}
	scrolls = []
	npcs = {}
	world_time = 0.0
	quests = []
	quest_history = []
	quest_seq = 0
	stats_changed.emit()
	inventory_changed.emit()
	name_changed.emit(player_name)
	world_loaded.emit()


## セーブを消して初期状態に戻す（デバッグ用・「最初から」）。
func new_game() -> void:
	delete_save()
	reset_state()
