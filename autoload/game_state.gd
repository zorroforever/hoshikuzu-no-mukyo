extends Node
## プレイヤーの永続状態とセーブ／ロード。
##
## セーブ形式（user://save.json）:
##   { "schema_version": 1, "player_name": "", "level": 1, "exp": 0, "gold": 0, "flags": {} }
## exp は「現在のレベル内での経験値」。必要量は exp_required() だけで決まる。
## 将来スキーマを変えるときは SCHEMA_VERSION を上げ、_migrate() に変換を足す。

signal level_up(new_level: int)
signal stats_changed
signal name_changed(new_name: String)

const SCHEMA_VERSION := 1
const DEFAULT_SAVE_PATH := "user://save.json"
const NAME_MAX_LENGTH := 12
const MAX_LEVEL := 99

var save_path: String = DEFAULT_SAVE_PATH
var player_name: String = ""
var level: int = 1
var exp: int = 0
var gold: int = 0
var flags: Dictionary = {}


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


func get_flag(flag: String, default: Variant = false) -> Variant:
	return flags.get(flag, default)


# ---------------------------------------------------------------- セーブ／ロード

func to_dict() -> Dictionary:
	return {
		"schema_version": SCHEMA_VERSION,
		"player_name": player_name,
		"level": level,
		"exp": exp,
		"gold": gold,
		"flags": flags.duplicate(true),
	}


func from_dict(d: Dictionary) -> void:
	d = _migrate(d)
	player_name = str(d.get("player_name", ""))
	level = clampi(int(d.get("level", 1)), 1, MAX_LEVEL)
	exp = maxi(int(d.get("exp", 0)), 0)
	gold = maxi(int(d.get("gold", 0)), 0)
	var f: Variant = d.get("flags", {})
	flags = (f as Dictionary).duplicate(true) if f is Dictionary else {}
	stats_changed.emit()
	name_changed.emit(player_name)


## 古いスキーマのセーブを現在の形に変換する。
func _migrate(d: Dictionary) -> Dictionary:
	var v := int(d.get("schema_version", 0))
	if v > SCHEMA_VERSION:
		push_warning("[GameState] 新しいバージョンのセーブです (v%d)。読める範囲で読み込みます。" % v)
	# v0 → v1: schema_version が無いだけで中身は同じ。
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
	stats_changed.emit()
	name_changed.emit(player_name)


## セーブを消して初期状態に戻す（デバッグ用・「最初から」）。
func new_game() -> void:
	delete_save()
	reset_state()
