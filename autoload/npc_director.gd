extends Node
## NpcDirector（論理層）：ヒロイン4人の「いまどこで何をしているか」を時計で進める。
## 設計は docs/design/agent-workflow.md §2。
##
## ・論理層（ここ）：NpcRecord を GameState.npcs に持ち、ワールド時計（GameState.world_time）に沿って
##   エリアグラフ上を動かす。プレイヤーのいないエリアでも止まらない（画面外は所要秒数で到着する）。
## ・表示層（HeroineActor）：プレイヤーが今いるエリアにだけ生み、論理層が決めた目的に向かって歩かせる。
##   画面内では出口まで歩いて出る／到着した出口に対応する入口から現れる。
##
## モード（文字列）：
##   ROAM         自分の巡回エリアをぶらぶらし、ときどき別の巡回エリアへ移る
##   TO_WORKSHOP  作業場へ向かう（着いたら WORK）
##   WORK         作業場で作業モーション
##   TO_PLAYER    プレイヤーのいるエリアまで来て、そばへ寄る（kind は ask / deliver）
##   ASK / DELIVER  InteractionQueue の順番が来て、プレイヤーに話しかけている
##   TALK         プレイヤーから話しかけられて会話中
##
## 「やりたいこと」は desired_for(task)（§2.4 の表）で決まる。Hub のタスク状態はここでは受けず、
## set_task() で外から差し込む（Hub 接続は後のフェーズ）。
## 経路は desired の目的地が変わったときだけ引き直す。タスク状態は保存しない（§2.6）。

const AreaGraph := preload("res://autoload/area_graph.gd")
const InteractionQueue := preload("res://autoload/interaction_queue.gd")
const HeroineActor := preload("res://scenes/characters/heroine_actor.gd")

const DATA_PATH := "res://data/heroines.json"

const ROAM := "ROAM"
const TALK := "TALK"
const TO_WORKSHOP := "TO_WORKSHOP"
const WORK := "WORK"
const TO_PLAYER := "TO_PLAYER"
const ASK := "ASK"
const DELIVER := "DELIVER"
const MODES := [ROAM, TALK, TO_WORKSHOP, WORK, TO_PLAYER, ASK, DELIVER]

## 順番が来たあと、会話が終わってから次に話しかけに来るまでの待ち秒数。
const COOLDOWN := 5.0
## auto_finish のとき、話しかけてから自動で終わるまでの秒数。
const AUTO_FINISH_AFTER := 2.0
const POS_SYNC_INTERVAL := 0.1
const MAX_DRIVE_STEPS := 400

signal heroine_met(npc_id: String)
signal interaction_started(npc_id: String, kind: String)
signal interaction_finished(npc_id: String)
signal talk_started(npc_id: String)
signal mode_changed(npc_id: String, mode: String)
signal actor_spawned(npc_id: String)
signal actor_despawned(npc_id: String)
## 画面外で別のエリアへ出発した / 到着した（エリア id は出発元 / 到着先）。
signal departed(npc_id: String, from_area: String, to_area: String)
signal arrived(npc_id: String, area_id: String)

## false のあいだは何も動かさない（アクターも出さない）。フェーズ1のチュートリアルが終わるまでも止まる。
var enabled := true
## true なら _process で実時間に沿って時計を進める。テストは false にして advance() で進める。
var auto_advance := true
## true なら ASK / DELIVER を AUTO_FINISH_AFTER 秒で自動的に終える（会話の中身は後のフェーズ）。
var auto_finish := true
var _held: Dictionary = {}
var time_scale := 1.0

var graph: RefCounted
var queue: RefCounted = InteractionQueue.new()

var _defs: Dictionary = {}
var _ids: Array[String] = []
var _dwell_range := Vector2(20.0, 45.0)
var _tasks: Dictionary = {}
var _actors: Dictionary = {}
var _goal_keys: Dictionary = {}
var _normalized: Dictionary = {}
var _return_modes: Dictionary = {}
var _interact_since: Dictionary = {}
var _player_area := ""
var _pos_timer := 0.0
var _rng := RandomNumberGenerator.new()


func _ready() -> void:
	_rng.randomize()
	graph = AreaGraph.load_file()
	_load_defs()
	SceneRouter.area_leaving.connect(_on_area_leaving)
	SceneRouter.area_changed.connect(_on_area_changed)
	SceneRouter.teleported.connect(_on_teleported)
	GameState.world_loaded.connect(reset_runtime)


func _load_defs() -> void:
	_defs = {}
	_ids = []
	var data: Variant = JSON.parse_string(FileAccess.get_file_as_string(DATA_PATH))
	if not (data is Dictionary):
		push_warning("[NpcDirector] %s を読み込めません" % DATA_PATH)
		return
	var dw: Variant = data.get("roam_dwell", [20.0, 45.0])
	if dw is Array and dw.size() == 2:
		_dwell_range = Vector2(float(dw[0]), float(dw[1]))
	var hs: Variant = data.get("heroines", {})
	if hs is Dictionary:
		for id in hs:
			if hs[id] is Dictionary:
				_defs[str(id)] = hs[id]
				_ids.append(str(id))


func seed_random(s: int) -> void:
	_rng.seed = s


# ---------------------------------------------------------------- 「やりたいこと」の表（§2.4）

## タスク状態から、ヒロインが今やりたいこと { mode, kind } を決める。task は
## { "id", "state", "answered", "received" }。空なら担当なし（ROAM）。
static func desired_for(task: Dictionary) -> Dictionary:
	if task.is_empty():
		return {"mode": ROAM, "kind": ""}
	match str(task.get("state", "")):
		"waiting_input":
			if bool(task.get("answered", false)):
				return {"mode": TO_WORKSHOP, "kind": ""}
			return {"mode": TO_PLAYER, "kind": "ask"}
		"awaiting_review":
			if bool(task.get("received", false)):
				return {"mode": ROAM, "kind": ""}
			return {"mode": TO_PLAYER, "kind": "deliver"}
		"running", "verifying", "starting", "queued":
			return {"mode": TO_WORKSHOP, "kind": ""}
	return {"mode": ROAM, "kind": ""}


## タスク状態を差し込む（空の辞書で担当を外す）。Hub から来るのは後のフェーズ。
func set_task(id: String, task: Dictionary) -> void:
	if not _defs.has(id):
		return
	var rec := _rec(id)
	if task.is_empty():
		_tasks.erase(id)
		rec["task_id"] = ""
	else:
		_tasks[id] = task.duplicate(true)
		rec["task_id"] = str(task.get("id", "task"))
	_refresh()


func get_task(id: String) -> Dictionary:
	return (_tasks[id] as Dictionary).duplicate(true) if _tasks.has(id) else {}


## いまの「やりたいこと」。注入されたタスクが無くても task_id が残っていれば実行中とみなす（§2.6）。
func desired(id: String) -> Dictionary:
	if _tasks.has(id):
		return desired_for(_tasks[id])
	if str(_rec(id).get("task_id", "")) != "":
		return desired_for({"id": "?", "state": "running"})
	return desired_for({})


# ---------------------------------------------------------------- 問い合わせ

func heroine_ids() -> Array[String]:
	return _ids.duplicate()


func heroine_name(id: String) -> String:
	return str((_defs.get(id, {}) as Dictionary).get("name", id))


func def_of(id: String) -> Dictionary:
	return (_defs.get(id, {}) as Dictionary).duplicate(true)


func roam_areas(id: String) -> Array:
	return ((_defs.get(id, {}) as Dictionary).get("roam_areas", []) as Array).duplicate()


func workshop_area(id: String) -> String:
	return str(((_defs.get(id, {}) as Dictionary).get("workshop", {}) as Dictionary).get("area", ""))


func workshop_pos(id: String) -> Vector3:
	return _vec(((_defs.get(id, {}) as Dictionary).get("workshop", {}) as Dictionary).get("pos", [0, 0, 0]))


func get_record(id: String) -> Dictionary:
	return _rec(id).duplicate(true)


func mode_of(id: String) -> String:
	return str(_rec(id).mode)


## いまいるエリア。画面外で移動中は ""。
func area_of(id: String) -> String:
	return str(_rec(id).area_id)


func is_in_transit(id: String) -> bool:
	return str(_rec(id).area_id) == ""


func eta_of(id: String) -> float:
	return float((_rec(id).route as Dictionary).get("eta", 0.0))


func route_path(id: String) -> Array:
	return ((_rec(id).route as Dictionary).get("path", []) as Array).duplicate()


func is_met(id: String) -> bool:
	return bool(_rec(id).met)


func get_actor(id: String) -> Node3D:
	var a: Variant = _actors.get(id)
	return a if is_instance_valid(a) else null


func is_active() -> bool:
	return enabled and bool(GameState.get_flag("tutorial_done", false))


func player_area() -> String:
	return _player_area


# ---------------------------------------------------------------- 時計

func _process(delta: float) -> void:
	if not auto_advance:
		return
	advance(delta * time_scale)


## ワールド時計を dt 秒進めて、全員を進める。
func advance(dt: float) -> void:
	if is_active():
		GameState.world_time += maxf(dt, 0.0)
	_refresh()
	if dt > 0.0:
		_pos_timer += dt
		if _pos_timer >= POS_SYNC_INTERVAL:
			_pos_timer = 0.0
			_sync_positions()


func _refresh() -> void:
	if not is_active():
		if not _actors.is_empty():
			_leave_area(false)
		return
	_track_player_area()
	var now := GameState.world_time
	for id in _ids:
		_step(id, now)
	_sync_actors()
	_update_goals()
	_update_queue(now)


func _step(id: String, now: float) -> void:
	var rec := _rec(id)
	_drive(rec, now)
	_apply_desire(rec, now)
	_drive(rec, now)


# ---------------------------------------------------------------- レコード

func _new_rec(id: String) -> Dictionary:
	var roam: Array = roam_areas(id)
	var area := str(roam[0]) if not roam.is_empty() else workshop_area(id)
	return {
		"id": id,
		"area_id": area,
		"pos": [],
		"mode": ROAM,
		"kind": "",
		"route": {"path": [], "idx": 0, "eta": 0.0, "depart_at": 0.0},
		"free_at": GameState.world_time + _dwell(),
		"entry": "",
		"task_id": "",
		"met": false,
		"talk_count": 0,
		"cooldown_until": 0.0,
	}


func _rec(id: String) -> Dictionary:
	var all: Dictionary = GameState.npcs
	if not all.has(id):
		all[id] = _new_rec(id)
		_normalized[id] = true
	elif not _normalized.has(id):
		_normalize(id, all[id])
		_normalized[id] = true
	return all[id]


## セーブから読んだ NpcRecord を整える。壊れた値は既定に戻し、会話の途中だったものは ROAM に戻す。
func _normalize(id: String, rec: Dictionary) -> void:
	var base := _new_rec(id)
	for k in base:
		if not rec.has(k):
			rec[k] = base[k]
	rec["id"] = id
	var area := str(rec.area_id)
	if area != "" and not graph.has_area(area):
		area = str(base.area_id)
	rec["area_id"] = area
	var p: Variant = rec.pos
	var pos_ok: bool = p is Array and p.size() == 3
	if pos_ok:
		for v in p:
			if not (v is int or v is float):
				pos_ok = false
	rec["pos"] = p if pos_ok else []
	if not (str(rec.mode) in MODES) or str(rec.mode) in [TALK, ASK, DELIVER]:
		rec["mode"] = ROAM
	rec["kind"] = str(rec.kind) if str(rec.mode) == TO_PLAYER else ""
	rec["met"] = bool(rec.met)
	rec["talk_count"] = int(rec.talk_count)
	rec["free_at"] = float(rec.free_at)
	rec["task_id"] = str(rec.task_id)
	rec["entry"] = ""
	rec["cooldown_until"] = 0.0
	# 経路
	var route: Dictionary = rec.route if rec.route is Dictionary else {}
	var path: Array = []
	var raw_path: Variant = route.get("path", [])
	var ok: bool = raw_path is Array
	if ok:
		for a in raw_path:
			if not graph.has_area(str(a)):
				ok = false
			path.append(str(a))
	var idx := int(route.get("idx", 0))
	if ok and not path.is_empty():
		ok = idx >= 0 and idx < path.size()
		if ok and str(rec.area_id) == "":
			ok = idx + 1 < path.size() and graph.has_edge(str(path[idx]), str(path[idx + 1]))
		elif ok:
			ok = str(path[idx]) == str(rec.area_id)
	else:
		ok = false
	if ok:
		rec["route"] = {"path": path, "idx": idx, "eta": float(route.get("eta", 0.0)), "depart_at": float(route.get("depart_at", 0.0))}
	else:
		rec["route"] = {"path": [], "idx": 0, "eta": 0.0, "depart_at": 0.0}
		if str(rec.area_id) == "":
			rec["area_id"] = str(base.area_id)


# ---------------------------------------------------------------- 経路

func _dwell() -> float:
	return _rng.randf_range(_dwell_range.x, _dwell_range.y)


func _route(rec: Dictionary) -> Dictionary:
	return rec.route


func _remaining(rec: Dictionary) -> int:
	var path: Array = _route(rec).path
	if path.is_empty():
		return 0
	return maxi(path.size() - 1 - int(_route(rec).idx), 0)


func _route_dest(rec: Dictionary) -> String:
	var path: Array = _route(rec).path
	return str(path.back()) if not path.is_empty() else str(rec.area_id)


func _is_onscreen(rec: Dictionary) -> bool:
	return _player_area != "" and str(rec.area_id) == _player_area and is_instance_valid(SceneRouter.current_area)


## 目的地 dest までの経路を引く。移動中なら、いま進んでいる辺の終点から先を引き直す（到着時刻は保つ）。
func _plan(rec: Dictionary, dest: String, now: float) -> void:
	var route := _route(rec)
	if dest == "" or not graph.has_area(dest):
		return
	if str(rec.area_id) == "":
		var path: Array = route.path
		var idx := int(route.idx)
		var from_id := str(path[idx])
		var to_id := str(path[idx + 1])
		var rest: Array = graph.shortest_path(to_id, dest)
		var np: Array = [from_id]
		if rest.is_empty():
			np.append(to_id)
		else:
			np.append_array(rest)
		route["path"] = np
		route["idx"] = 0
		return
	var p: Array = graph.shortest_path(str(rec.area_id), dest)
	if p.size() <= 1:
		route["path"] = []
		route["idx"] = 0
	else:
		route["path"] = p
		route["idx"] = 0
	route["depart_at"] = now


func _truncate_trip(rec: Dictionary) -> void:
	var route := _route(rec)
	var path: Array = route.path
	if str(rec.area_id) == "" and not path.is_empty():
		var idx := int(route.idx)
		route["path"] = [path[idx], path[idx + 1]]
		route["idx"] = 0
	else:
		route["path"] = []
		route["idx"] = 0


func _begin_transit(rec: Dictionary, start: float) -> bool:
	var route := _route(rec)
	var path: Array = route.path
	var idx := int(route.idx)
	if idx + 1 >= path.size():
		return false
	var from_id := str(path[idx])
	var to_id := str(path[idx + 1])
	var sec: float = graph.seconds(from_id, to_id)
	if sec < 0.0:
		route["path"] = []
		route["idx"] = 0
		return false
	rec["area_id"] = ""
	rec["pos"] = []
	rec["entry"] = ""
	route["eta"] = start + sec
	departed.emit(str(rec.id), from_id, to_id)
	return true


## 時刻 now までに起きることを順に片づける（画面外の移動の出発・到着、巡回の出発）。
func _drive(rec: Dictionary, now: float) -> void:
	var steps := 0
	while steps < MAX_DRIVE_STEPS:
		steps += 1
		var route := _route(rec)
		var path: Array = route.path
		var mode := str(rec.mode)
		if str(rec.area_id) == "":
			var eta := float(route.eta)
			if now < eta:
				return
			var idx := int(route.idx) + 1
			route["idx"] = idx
			var prev_id := str(path[idx - 1])
			rec["area_id"] = str(path[idx])
			rec["pos"] = []
			rec["entry"] = graph.arrive_spawn(prev_id, str(rec.area_id)) if str(rec.area_id) == _player_area and _player_area != "" else ""
			arrived.emit(str(rec.id), str(rec.area_id))
			if idx < path.size() - 1:
				route["depart_at"] = eta
				continue
			route["path"] = []
			route["idx"] = 0
			_on_final_arrival(rec, eta)
			continue
		if _remaining(rec) > 0:
			if _is_onscreen(rec):
				return
			var depart := float(route.depart_at)
			if now < depart:
				return
			if not _begin_transit(rec, depart):
				continue
			continue
		if mode == ROAM and now >= float(rec.free_at):
			var t := float(rec.free_at)
			var dest := _pick_roam_dest(rec)
			if dest != "" and dest != str(rec.area_id):
				_plan(rec, dest, t)
				if _remaining(rec) > 0:
					continue
			rec["free_at"] = t + _dwell()
			continue
		return
	rec["free_at"] = now + 1.0


func _on_final_arrival(rec: Dictionary, t: float) -> void:
	var id := str(rec.id)
	match str(rec.mode):
		ROAM:
			rec["free_at"] = t + _dwell()
		TO_WORKSHOP:
			if str(rec.area_id) == workshop_area(id) and not _is_onscreen(rec):
				var wp := workshop_pos(id)
				rec["pos"] = [wp.x, wp.y, wp.z]
				_set_mode(rec, WORK, "")


func _pick_roam_dest(rec: Dictionary) -> String:
	var id := str(rec.id)
	var roam: Array = roam_areas(id)
	var here := str(rec.area_id)
	var options: Array = []
	for a in roam:
		if str(a) != here and not (graph.shortest_path(here, str(a)).is_empty()):
			options.append(str(a))
	if options.is_empty():
		return ""
	if not (here in roam):
		var best := ""
		var best_s := INF
		for a in options:
			var s: float = graph.path_seconds(graph.shortest_path(here, str(a)))
			if s < best_s:
				best_s = s
				best = str(a)
		return best
	return str(options[_rng.randi() % options.size()])


# ---------------------------------------------------------------- やりたいことを反映する

func _set_mode(rec: Dictionary, mode: String, kind: String) -> void:
	var changed := str(rec.mode) != mode
	rec["mode"] = mode
	rec["kind"] = kind
	if changed:
		mode_changed.emit(str(rec.id), mode)


func _apply_desire(rec: Dictionary, now: float) -> void:
	var id := str(rec.id)
	var cur := str(rec.mode)
	if cur in [TALK, ASK, DELIVER]:
		return
	var d := desired(id)
	var want := str(d.mode)
	match want:
		ROAM:
			if cur != ROAM:
				_set_mode(rec, ROAM, "")
				_truncate_trip(rec)
				rec["free_at"] = now + _dwell()
				queue.cancel(id)
		TO_WORKSHOP:
			var ws := workshop_area(id)
			if cur == WORK and str(rec.area_id) == ws:
				return
			if cur != TO_WORKSHOP:
				_set_mode(rec, TO_WORKSHOP, "")
				queue.cancel(id)
			if _route_dest(rec) != ws and not (str(rec.area_id) == "" and _route_dest(rec) == ws):
				_plan(rec, ws, now)
			if _remaining(rec) == 0 and str(rec.area_id) == ws and not _is_onscreen(rec):
				var wp := workshop_pos(id)
				rec["pos"] = [wp.x, wp.y, wp.z]
				_set_mode(rec, WORK, "")
		TO_PLAYER:
			var kind := str(d.kind)
			if cur != TO_PLAYER or str(rec.kind) != kind:
				_set_mode(rec, TO_PLAYER, kind)
			if _player_area != "" and _route_dest(rec) != _player_area:
				_plan(rec, _player_area, now)


# ---------------------------------------------------------------- 表示層（アクター）の出し入れ

func _track_player_area() -> void:
	if SceneRouter.busy:
		return
	var cur := SceneRouter.current_area_id
	if cur != _player_area:
		if _player_area != "":
			_leave_area(true)
		_player_area = cur


func _on_area_leaving(_area_id: String) -> void:
	if not _actors.is_empty():
		_leave_area(true)
	_player_area = ""
	queue.clear()


func _on_area_changed(area_id: String, _spawn_id: String) -> void:
	if _player_area != "" and _player_area != area_id:
		_leave_area(true)
	_player_area = area_id
	queue.clear()
	_refresh()


func _on_teleported(area_id: String, _spawn_id: String) -> void:
	# 帰還の巻物などの瞬間移動。area_changed と同じ扱いで、追いかけている人の経路を引き直す。
	_player_area = area_id
	_refresh()


## プレイヤーがエリアを離れる（または止まる）。アクターの位置を記録して片づける。
func _leave_area(keep_state: bool) -> void:
	for id in _actors.keys():
		var rec := _rec(str(id))
		var a: Variant = _actors[id]
		if keep_state and is_instance_valid(a):
			var p: Vector3 = (a as Node3D).global_position
			rec["pos"] = [p.x, p.y, p.z]
		if _remaining(rec) > 0:
			_route(rec)["depart_at"] = GameState.world_time
		if str(rec.mode) in [ASK, DELIVER]:
			_set_mode(rec, TO_PLAYER, str(rec.kind))
			queue.release(str(id))
		_despawn(str(id))
	queue.clear()


func _sync_actors() -> void:
	var area := SceneRouter.current_area
	var valid_area: bool = is_instance_valid(area) and _player_area != "" and _player_area == SceneRouter.current_area_id
	for id in _ids:
		var rec := _rec(id)
		var should: bool = valid_area and str(rec.area_id) == _player_area
		var has: bool = is_instance_valid(_actors.get(id))
		if should and not has:
			_spawn(id, rec, area)
		elif not should and has:
			_despawn(id)
		elif not has and _actors.has(id):
			_actors.erase(id)


func _spawn(id: String, rec: Dictionary, area: Node3D) -> void:
	var def: Dictionary = _defs[id]
	var actor := HeroineActor.new()
	actor.setup(id, str(def.get("name", id)), HeroineActor.parse_look(def.get("look", {})))
	area.add_child(actor)
	var pos: Vector3
	var p: Array = rec.pos
	var entry := str(rec.entry)
	if p.size() == 3:
		pos = Vector3(float(p[0]), float(p[1]), float(p[2]))
	elif entry != "" and area.has_method("get_spawn_ids") and entry in area.get_spawn_ids():
		pos = area.get_spawn_transform(entry).origin
	else:
		pos = _random_wander_point(str(rec.area_id), area)
	var player := SceneRouter.get_player()
	if player != null:
		var d := pos - player.global_position
		d.y = 0.0
		if d.length() < 1.4:
			var dir := d.normalized() if d.length() > 0.05 else Vector3.RIGHT
			pos = player.global_position + dir * 1.9
			pos.y = maxf(pos.y, 0.05)
	actor.global_position = pos
	actor.reached_exit.connect(_on_reached_exit)
	actor.reached_point.connect(_on_reached_point)
	_actors[id] = actor
	_goal_keys.erase(id)
	rec["entry"] = ""
	actor_spawned.emit(id)


func _random_wander_point(area_id: String, area: Node3D) -> Vector3:
	var rects: Array = graph.wander_rects(area_id)
	if rects.is_empty():
		return Vector3(0, 0.05, 0)
	var r: Array = rects[_rng.randi() % rects.size()]
	return Vector3(_rng.randf_range(float(r[0]), float(r[2])), 0.05, _rng.randf_range(float(r[1]), float(r[3])))


func _despawn(id: String) -> void:
	var a: Variant = _actors.get(id)
	_actors.erase(id)
	_goal_keys.erase(id)
	if is_instance_valid(a):
		var node := a as Node
		if node.get_parent() != null:
			node.get_parent().remove_child(node)
		node.queue_free()
		actor_despawned.emit(id)


func _sync_positions() -> void:
	for id in _actors:
		var a: Variant = _actors[id]
		if is_instance_valid(a):
			var rec := _rec(str(id))
			var p: Vector3 = (a as Node3D).global_position
			rec["pos"] = [p.x, p.y, p.z]


# ---------------------------------------------------------------- アクターの目的

func _goal_for(rec: Dictionary) -> Dictionary:
	var id := str(rec.id)
	var area := SceneRouter.current_area
	var mode := str(rec.mode)
	if mode == TALK:
		return {"key": "hold", "kind": "hold"}
	if mode in [ASK, DELIVER]:
		return {"key": "player", "kind": "player"}
	if _remaining(rec) > 0:
		var path: Array = _route(rec).path
		var idx := int(_route(rec).idx)
		var ex := str(graph.exit_of(str(rec.area_id), str(path[idx + 1])))
		var pos: Vector3 = area.get_exit_position(ex) if area != null and area.has_method("get_exit_position") else Vector3(NAN, NAN, NAN)
		if is_nan(pos.x):
			return {"key": "hold", "kind": "hold"}
		return {"key": "exit:%s" % ex, "kind": "exit", "pos": pos}
	match mode:
		WORK, TO_WORKSHOP:
			var ws: Dictionary = (_defs[id] as Dictionary).get("workshop", {})
			return {"key": "work", "kind": "work", "pos": _vec(ws.get("pos", [0, 0, 0])), "look": _vec(ws.get("look_at", [0, 1, 0]))}
		TO_PLAYER:
			return {"key": "player", "kind": "player"}
	return {"key": "wander:%s" % str(rec.area_id), "kind": "wander", "rects": graph.wander_rects(str(rec.area_id))}


func _update_goals() -> void:
	for id in _actors.keys():
		var a: Variant = _actors[id]
		if not is_instance_valid(a):
			continue
		var g := _goal_for(_rec(str(id)))
		if str(_goal_keys.get(id, "")) != str(g.key):
			_goal_keys[id] = g.key
			(a as HeroineActor).set_goal(g)


func _on_reached_exit(id: String) -> void:
	var rec := _rec(id)
	if _remaining(rec) <= 0 or str(rec.area_id) == "" or str(rec.mode) in [TALK, ASK, DELIVER]:
		return
	if _begin_transit(rec, GameState.world_time):
		_despawn(id)
		_refresh()


func _on_reached_point(id: String) -> void:
	var rec := _rec(id)
	if str(rec.mode) == TO_WORKSHOP and str(rec.area_id) == workshop_area(id) and _remaining(rec) == 0:
		_set_mode(rec, WORK, "")


# ---------------------------------------------------------------- InteractionQueue（NPC から話しかける順番）

func _update_queue(now: float) -> void:
	if _player_area == "":
		return
	for id in _ids:
		var rec := _rec(id)
		var a: Variant = _actors.get(id)
		var wants: bool = str(rec.mode) == TO_PLAYER and is_instance_valid(a) \
				and (a as HeroineActor).is_near_player() and now >= float(rec.cooldown_until)
		if wants:
			queue.request(id, str(rec.kind))
		elif queue.has(id):
			queue.cancel(id)
	# 順番を持っている人の状態が合わなくなったら返す。
	if queue.is_busy():
		var cid: String = queue.current_id()
		if not (str(_rec(cid).mode) in [ASK, DELIVER]):
			queue.release(cid)
	if auto_finish:
		for id in _ids:
			if _held.has(id):
				continue   # 本物の会話（委託の質問・納品）が持っている間は自動で終えない
			if str(_rec(id).mode) in [ASK, DELIVER] and now >= float(_interact_since.get(id, now)) + AUTO_FINISH_AFTER:
				finish_interaction(id)
	var can_start: bool = not EventBus.is_modal_open() and not SceneRouter.busy and not _talk_active()
	var granted: Dictionary = queue.grant(can_start, func(cid: String) -> bool:
		var act: Variant = _actors.get(cid)
		return is_instance_valid(act) and (act as HeroineActor).is_near_player())
	if not granted.is_empty():
		_start_interaction(str(granted.id), str(granted.kind), now)


func _talk_active() -> bool:
	for id in _ids:
		if str(_rec(id).mode) == TALK:
			return true
	return false


func _start_interaction(id: String, kind: String, now: float) -> void:
	var rec := _rec(id)
	_set_mode(rec, DELIVER if kind == "deliver" else ASK, kind)
	_interact_since[id] = now
	_meet(id)
	var a := get_actor(id) as HeroineActor
	if a != null:
		a.show_bubble("できたよ！見て見て" if kind == "deliver" else "あの…ちょっといいですか？", 0.0)
	interaction_started.emit(id, kind)
	_update_goals()


## 質問・納品の会話を本物の UI が受け持つ。finish_interaction まで auto_finish で終わらせない。
func hold_interaction(id: String) -> void:
	_held[id] = true


## ASK / DELIVER を終える（会話が済んだ・順番を返す）。次の行き先は desired から決め直す。
func finish_interaction(id: String) -> void:
	_held.erase(id)
	var rec := _rec(id)
	if not (str(rec.mode) in [ASK, DELIVER, TALK]):
		return
	var now := GameState.world_time
	queue.release(id)
	_interact_since.erase(id)
	_set_mode(rec, ROAM, "")
	rec["cooldown_until"] = now + COOLDOWN
	rec["free_at"] = now + _dwell()
	var a := get_actor(id) as HeroineActor
	if a != null:
		a.show_bubble("", 0.0)
		a.end_talk()
	interaction_finished.emit(id)
	_refresh()


# ---------------------------------------------------------------- 会話（プレイヤーから話しかける）

## 初対面なら友達になる。初めてなら true。
func _meet(id: String) -> bool:
	var rec := _rec(id)
	if bool(rec.met):
		return false
	rec["met"] = true
	EventBus.toast("%sと友達になった！" % heroine_name(id))
	heroine_met.emit(id)
	GameState.save_game()
	return true


## プレイヤーが話しかけた。会話が終わるまで待ち、{ id, speaker, lines, first } を返す
## （UI が無いときは待たずにすぐ返す）。
func talk(id: String) -> Dictionary:
	if not is_active() or not is_instance_valid(_actors.get(id)):
		return {}
	var rec := _rec(id)
	var prev := str(rec.mode)
	if prev == TALK:
		return {}
	_return_modes[id] = prev
	_set_mode(rec, TALK, "")
	queue.cancel(id)
	var actor := _actors[id] as HeroineActor
	actor.begin_talk()
	actor.show_bubble("", 0.0)
	_goal_keys[id] = "hold"
	actor.set_goal({"key": "hold", "kind": "hold"})
	var first := _meet(id)
	var def: Dictionary = _defs[id]
	var lines: Array[String] = []
	if first:
		lines.append(str(def.get("intro", "")))
	var idle: Array = def.get("lines", [])
	if not idle.is_empty():
		lines.append(str(idle[int(rec.talk_count) % idle.size()]))
	rec["talk_count"] = int(rec.talk_count) + 1
	var result := {"id": id, "speaker": heroine_name(id), "lines": lines, "first": first}
	talk_started.emit(id)
	var ui := get_tree().get_first_node_in_group("ui_root")
	if ui != null and ui.get("dialogue") != null:
		await ui.dialogue.show_lines(heroine_name(id), lines)
		# 依頼の巻物を持っていれば、渡す話に進める（委託フロー）
		if ui.get("commission") != null and Commission.can_offer():
			await ui.commission.open_handover(id)
	_end_talk(id)
	return result


func _end_talk(id: String) -> void:
	if not GameState.npcs.has(id) or not is_active():
		return
	var rec := _rec(id)
	if str(rec.mode) != TALK:
		return
	var prev := str(_return_modes.get(id, ROAM))
	_return_modes.erase(id)
	var a := get_actor(id) as HeroineActor
	if a != null:
		a.end_talk()
	if prev in [ASK, DELIVER]:
		finish_interaction(id)
		return
	_set_mode(rec, prev if prev in [ROAM, TO_WORKSHOP, WORK, TO_PLAYER] else ROAM, str(rec.kind))
	rec["cooldown_until"] = GameState.world_time + COOLDOWN
	_goal_keys.erase(id)
	_refresh()


# ---------------------------------------------------------------- 外から動かす（デバッグ・テスト・後のフェーズ）

## 指定のエリアへ直接置く（移動中の経路は捨てる）。pos を渡すとそこに置く。
func place(id: String, area_id: String, pos: Variant = null) -> void:
	if not _defs.has(id) or not graph.has_area(area_id):
		return
	var rec := _rec(id)
	rec["area_id"] = area_id
	rec["route"] = {"path": [], "idx": 0, "eta": 0.0, "depart_at": 0.0}
	rec["entry"] = ""
	rec["pos"] = [pos.x, pos.y, pos.z] if pos is Vector3 else []
	if str(rec.mode) in [TALK, ASK, DELIVER]:
		queue.release(id)
	_set_mode(rec, ROAM, "")
	rec["free_at"] = GameState.world_time + _dwell()
	if is_instance_valid(_actors.get(id)):
		_despawn(id)
	_refresh()


## 巡回の移動として area_id へ向かわせる（ROAM のまま、いま出発する）。
func send_to(id: String, area_id: String) -> void:
	if not _defs.has(id) or not graph.has_area(area_id):
		return
	var rec := _rec(id)
	_set_mode(rec, ROAM, "")
	_plan(rec, area_id, GameState.world_time)
	rec["free_at"] = GameState.world_time + _dwell()
	_refresh()


func set_free_at(id: String, t: float) -> void:
	_rec(id)["free_at"] = t


## 実行時の状態を捨てる（アクター・順番待ち・差し込んだタスク）。セーブの読み込みや新規開始のときに呼ばれる。
func reset_runtime() -> void:
	for id in _actors.keys():
		_despawn(str(id))
	queue.clear()
	_goal_keys.clear()
	_normalized.clear()
	_return_modes.clear()
	_interact_since.clear()
	_held.clear()
	_tasks.clear()
	_player_area = ""
	_pos_timer = 0.0


static func _vec(v: Variant) -> Vector3:
	if v is Array and v.size() >= 3:
		return Vector3(float(v[0]), float(v[1]), float(v[2]))
	return Vector3.ZERO
