extends Node
## 掲示板のクエスト（フェーズ2-6）。
##
## 掲示板に出るのは3タイプだけ（data/quests.json のテンプレートから作る）。
##   search     捜索：まだ会っていないヒロインごとに1件。会って話すと達成（NpcDirector.heroine_met）。
##   commission 開発の委託：受注すると、巻物と結びついていない「枠」ができる。巻物を渡す以降は後のフェーズ（入口だけ用意）。
##   star       流れ星：同時に1件。受けている間、エリアを移るたび確率 chance で移動先に星が落ちる。
## 受注中のクエストは GameState.quests、終わったもの（達成・破棄）は GameState.quest_history に保存する。全タイプ合わせて max_active 件まで。
##
## 後半は、タスクに結びついた従来のクエスト（フェーズ1のモックと Hub のクエスト）の仕組み。
## 掲示板には出さない。テストでは tests/fixtures/legacy_quests.json を load_fixtures で読み込んで使う。
## 報酬は task_id ごとに1回だけ（GameState.rewarded_tasks）。

signal quest_started(quest_id: String, task_id: String)
signal quest_progress(quest_id: String, pct: float, step: String)
signal quest_said(quest_id: String, text: String)
## status: "success" | "failure" | "cancelled"。rewards は付与した報酬（成功時のみ中身あり）。
signal quest_finished(quest_id: String, status: String, summary: String, rewards: Dictionary)
## Hub の承認待ちになった／承認されて動き出した。
signal quest_awaiting_approval(quest_id: String)
signal quest_running(quest_id: String)
## 一覧（進行中・履歴・タスク連動のクエスト）が変わった。
signal quests_changed
## 掲示板のクエストを受注した／達成した／破棄した。
signal quest_accepted(quest_id: String, type: String)
signal quest_completed(quest_id: String, type: String, rewards: Dictionary)
signal quest_abandoned(quest_id: String)
## 流れ星が落ちた（area_id）／拾われた。
signal star_fell(area_id: String)

const TEMPLATES_PATH := "res://data/quests.json"
const FIXTURES_PATH := "res://tests/fixtures/legacy_quests.json"
const ShootingStar := preload("res://scenes/effects/shooting_star.gd")

const TYPE_SEARCH := "search"
const TYPE_COMMISSION := "commission"
const TYPE_STAR := "star"
const STATE_ACTIVE := "active"
const STATE_COMPLETED := "completed"
const STATE_ABANDONED := "abandoned"
## 対話ログの種類（docs/design/agent-workflow.md §3.5）。
const LOG_KINDS := ["prompt", "say", "question", "answer", "revision", "result", "review", "system"]
const MAX_LOG_ENTRIES := 1000
const MAX_LOG_TEXT := 8000
## 流れ星が落ちないエリア（屋内）。
const INDOOR_AREAS := ["home_interior"]

const HUB_PREFIX := "hub:"

## タスクに結びついた従来のクエストの定義（フィクスチャ＋Hub）。掲示板には出さない。
var task_quests: Array[Dictionary] = []
var _fixtures: Array[Dictionary] = []
var hub_quests: Array[Dictionary] = []
var _stubs: Dictionary = {}   # 一覧に無い Hub タスクの仮のクエスト
var _by_id: Dictionary = {}
var _active: Dictionary = {}   # quest_id -> task_id
var _task_to_quest: Dictionary = {}


## 掲示板のクエストの設定（data/quests.json）。
var max_active := 10
var history_max := 100
var star_chance := 0.2
var templates: Dictionary = {}   # type -> テンプレート（辞書）
var rng := RandomNumberGenerator.new()
var _pos_rng := RandomNumberGenerator.new()   # 星の着地点用（落ちるかの判定の乱数列とは分けておく）

var _star: Node3D
var _star_quest_id := ""


func _ready() -> void:
	rng.randomize()
	_pos_rng.randomize()
	load_templates()
	AgentBridge.task_progress.connect(_on_task_progress)
	AgentBridge.task_said.connect(_on_task_said)
	AgentBridge.task_finished.connect(_on_task_finished)
	AgentBridge.task_started.connect(_on_task_started)
	AgentBridge.task_adopted.connect(_on_task_adopted)
	AgentBridge.approval_requested.connect(_on_approval_requested)
	HubClient.welcomed.connect(_on_hub_welcome)
	SceneRouter.area_changed.connect(_on_area_changed)
	SceneRouter.area_leaving.connect(_on_area_leaving)
	GameState.world_loaded.connect(_clear_star)
	# NpcDirector は autoload の並びで後ろにあるので、つなぐのは全部そろってから。
	_connect_world.call_deferred()


func _connect_world() -> void:
	if not NpcDirector.heroine_met.is_connected(_on_heroine_met):
		NpcDirector.heroine_met.connect(_on_heroine_met)


## タスクに結びついた従来のクエストを読み込む（テスト用のフィクスチャ。掲示板には出ない）。
func load_fixtures(path: String = FIXTURES_PATH) -> void:
	_fixtures.clear()
	var text := FileAccess.get_file_as_string(path)
	var data: Variant = JSON.parse_string(text) if text != "" else null
	if not (data is Array):
		push_warning("[QuestManager] %s を読めませんでした" % path)
		return
	for q in data:
		if q is Dictionary and q.has("id"):
			var quest: Dictionary = q
			_fixtures.append(quest)
	_rebuild()


func _rebuild() -> void:
	task_quests.clear()
	_by_id.clear()
	for q in _fixtures:
		task_quests.append(q)
	for q in hub_quests:
		task_quests.append(q)
	for q in task_quests:
		_by_id[str(q.id)] = q
	for qid in _stubs:
		if not _by_id.has(qid):
			_by_id[qid] = _stubs[qid]
	quests_changed.emit()


## Hub の welcome のクエストに置き換える（agents は表示名の解決用）。
func set_hub_quests(hub_list: Array, agents: Array = []) -> void:
	var names := {}
	for a in agents:
		if a is Dictionary:
			names[str(a.get("id", ""))] = str(a.get("name", a.get("id", "")))
	hub_quests.clear()
	for h in hub_list:
		if not (h is Dictionary) or str(h.get("id", "")) == "":
			continue
		var hid := str(h.id)
		var agent := str(h.get("agent", ""))
		hub_quests.append({
			"id": HUB_PREFIX + hid, "hub_quest_id": hid, "source": "hub",
			"title": str(h.get("title", hid)), "description": str(h.get("description", "")),
			"agent_id": "hub", "hub_agent": agent, "agent_name": names.get(agent, agent),
			"project_name": str(h.get("project_name", "")),
			"worker_npc": str(h.get("worker_npc", "")),
			"rewards": h.get("rewards", {}) if h.get("rewards") is Dictionary else {},
			"params": {},
		})
	_rebuild()


## 進行中の Hub タスクが無ければ Hub のクエストを一覧から外す（テスト用）。
func clear_hub_quests() -> void:
	hub_quests.clear()
	_rebuild()


func is_hub_quest(quest_id: String) -> bool:
	return str(_by_id.get(quest_id, {}).get("source", "")) == "hub"


func _on_hub_welcome(hub_list: Array, agents: Array) -> void:
	set_hub_quests(hub_list, agents)


func get_quest(quest_id: String) -> Dictionary:
	return _by_id.get(quest_id, {})


func is_active(quest_id: String) -> bool:
	return _active.has(quest_id)


func get_task_id(quest_id: String) -> String:
	return str(_active.get(quest_id, ""))


func get_active_quest_ids() -> Array:
	return _active.keys()


## 担当NPCが作業中のクエスト（無ければ ""）。
func active_quest_for_worker(worker_id: String) -> String:
	for qid in _active:
		if str(_by_id.get(qid, {}).get("worker_npc", "")) == worker_id:
			return qid
	return ""


func is_worker_busy(worker_id: String) -> bool:
	return active_quest_for_worker(worker_id) != ""


func completed_count(quest_id: String) -> int:
	return int(GameState.get_flag("quest_done:" + quest_id, 0))


## 受注できるか。できなければ理由を返す（できるなら ""）。
func can_accept(quest_id: String) -> String:
	if not _by_id.has(quest_id):
		return "そのクエストはありません。"
	if is_active(quest_id):
		return "このクエストは進行中です。"
	var worker := str(_by_id[quest_id].get("worker_npc", ""))
	if worker != "" and is_worker_busy(worker):
		return "担当の人が別の作業中です。"
	if is_hub_quest(quest_id):
		if HubClient.state == HubClient.State.AUTH_FAILED:
			return "Hub の認証に失敗しています（token を確認してください）。"
		if not HubClient.is_ready():
			return "Hub に接続されていません。本物の依頼は Hub が必要です。"
	return ""


## 受注する。成功したら task_id を返す（失敗は ""）。
func accept(quest_id: String) -> String:
	var reason := can_accept(quest_id)
	if reason != "":
		EventBus.toast(reason)
		return ""
	var q: Dictionary = _by_id[quest_id]
	var params: Dictionary = (q.get("params", {}) as Dictionary).duplicate(true)
	params["title"] = q.get("title", "")
	params["quest_id"] = quest_id
	var options := {}
	if is_hub_quest(quest_id):
		options = {"hub_quest_id": str(q.get("hub_quest_id", "")), "hub_agent": str(q.get("hub_agent", ""))}
	var task_id := AgentBridge.start_task(str(q.get("agent_id", "")), params, {"quest_id": quest_id}, options)
	if task_id == "":
		EventBus.toast("依頼を出せませんでした…")
		return ""
	_active[quest_id] = task_id
	_task_to_quest[task_id] = quest_id
	EventBus.toast("依頼「%s」を受けました！" % q.get("title", ""))
	quest_started.emit(quest_id, task_id)
	return task_id


## 進行中のクエストを取り消す。
func cancel(quest_id: String) -> bool:
	if not is_active(quest_id):
		return false
	return AgentBridge.cancel(_active[quest_id])


func get_progress(quest_id: String) -> Dictionary:
	if not is_active(quest_id):
		return {}
	return AgentBridge.get_task(_active[quest_id])


## ゲーム側の進行状況を忘れる（ゲームの再起動の模擬・テスト用）。Hub のタスクには何もしない。
func forget_all() -> void:
	_active.clear()
	_task_to_quest.clear()


func reset() -> void:
	_clear_star()
	for qid in _active.keys():
		AgentBridge.cancel(_active[qid])
	_active.clear()
	_task_to_quest.clear()


func _on_task_progress(task_id: String, pct: float, step: String) -> void:
	if _task_to_quest.has(task_id):
		quest_progress.emit(_task_to_quest[task_id], pct, step)


func _on_task_said(task_id: String, text: String) -> void:
	if not _task_to_quest.has(task_id):
		return
	var qid: String = _task_to_quest[task_id]
	quest_said.emit(qid, text)
	EventBus.log_line(_worker_display_name(qid), text)


func _on_task_started(task_id: String, _agent: String) -> void:
	if _task_to_quest.has(task_id):
		quest_running.emit(_task_to_quest[task_id])


func _on_approval_requested(task_id: String, _request: Dictionary) -> void:
	if _task_to_quest.has(task_id):
		quest_awaiting_approval.emit(_task_to_quest[task_id])


func is_awaiting_approval(quest_id: String) -> bool:
	return is_active(quest_id) and AgentBridge.is_awaiting_approval(str(_active[quest_id]))


## Hub に既にあるタスクを引き継ぐ（ゲームの再起動後など）。
func _on_task_adopted(task_id: String, meta: Dictionary, active: bool) -> void:
	var qid := str(meta.get("quest_id", ""))
	if not _by_id.has(qid):
		# Hub の設定が変わって一覧に無いクエスト：報酬の無い仮のクエストとして扱う
		var stub := {"id": qid, "hub_quest_id": qid.trim_prefix(HUB_PREFIX), "source": "hub",
			"title": qid.trim_prefix(HUB_PREFIX), "description": "", "agent_id": "hub", "worker_npc": "",
			"rewards": {}, "params": {}}
		_stubs[qid] = stub
		_by_id[qid] = stub
	_task_to_quest[task_id] = qid
	if active:
		_active[qid] = task_id
		quest_started.emit(qid, task_id)


func _on_task_finished(task_id: String, status: String, summary: String) -> void:
	if not _task_to_quest.has(task_id):
		return
	var qid: String = _task_to_quest[task_id]
	_task_to_quest.erase(task_id)
	if _active.get(qid, "") == task_id:
		_active.erase(qid)
	var q: Dictionary = _by_id.get(qid, {})
	var granted := {}
	match status:
		"success":
			if GameState.has_rewarded(task_id):
				# 再接続やゲームの再起動で result が再送された。報酬は付与済みなので何もしない
				print("[QuestManager] 報酬は付与済みです: %s" % task_id)
			else:
				var rewards: Dictionary = q.get("rewards", {})
				granted = {"exp": int(rewards.get("exp", 0)), "gold": int(rewards.get("gold", 0))}
				GameState.add_gold(granted.gold)
				granted["levels"] = GameState.add_exp(granted.exp)
				GameState.set_flag("quest_done:" + qid, completed_count(qid) + 1)
				GameState.mark_rewarded(task_id)
				GameState.save_game()
				EventBus.toast("クエスト達成！「%s」 EXP +%d / %d G" % [q.get("title", ""), granted.exp, granted.gold])
		"failure":
			EventBus.toast("クエスト失敗…「%s」 もう一度受注できます。" % q.get("title", ""))
		_:
			EventBus.toast("「%s」を取り消しました。" % q.get("title", ""))
	if summary != "":
		EventBus.log_line(_worker_display_name(qid), summary.get_slice("\n", 0))
	quest_finished.emit(qid, status, summary, granted)


# ================================================================ 掲示板のクエスト（3タイプ）

## data/quests.json のテンプレートを読む。
func load_templates(path: String = TEMPLATES_PATH) -> void:
	templates.clear()
	var text := FileAccess.get_file_as_string(path)
	var data: Variant = JSON.parse_string(text) if text != "" else null
	if not (data is Dictionary):
		push_warning("[QuestManager] %s を読めませんでした" % path)
		return
	max_active = maxi(int(data.get("max_active", 10)), 1)
	history_max = maxi(int(data.get("history_max", 100)), 1)
	for t in data.get("templates", []):
		if t is Dictionary and str(t.get("type", "")) != "":
			templates[str(t.type)] = t
	star_chance = clampf(float((templates.get(TYPE_STAR, {}) as Dictionary).get("chance", 0.2)), 0.0, 1.0)


func seed_random(value: int) -> void:
	rng.seed = value
	_pos_rng.seed = value + 1


# ---------------------------------------------------------------- 報酬の式（ここだけに定義する）

## 開発の委託の報酬。EXP = 基本値 + floor(消費トークン数 / tokens_per_exp)、ゴールドは固定。
## トークン数が不明（負）なら 0 として数える。
func commission_rewards(tokens: int) -> Dictionary:
	var r: Dictionary = (templates.get(TYPE_COMMISSION, {}) as Dictionary).get("rewards", {})
	var per := maxi(int(r.get("tokens_per_exp", 1000)), 1)
	return {"exp": int(r.get("base_exp", 100)) + maxi(tokens, 0) / per, "gold": int(r.get("gold", 100))}


# ---------------------------------------------------------------- 掲示板に出るもの（オファー）

## 掲示板に並べる募集。offer_id は "search:<ヒロイン id>" / "commission" / "star"。
func get_offers() -> Array[Dictionary]:
	var out: Array[Dictionary] = []
	var tpl: Dictionary = templates.get(TYPE_SEARCH, {})
	if not tpl.is_empty():
		for hid in NpcDirector.heroine_ids():
			if NpcDirector.is_met(hid):
				continue   # 会ったヒロインの捜索は、もう出ない
			var areas: Array[String] = []
			for a in NpcDirector.roam_areas(hid):
				areas.append(NpcDirector.graph.area_name(str(a)))
			out.append({
				"offer_id": "search:%s" % hid, "type": TYPE_SEARCH, "target": hid,
				"title": str(tpl.get("title", "%sを探して")) % NpcDirector.heroine_name(hid),
				"description": str(tpl.get("description", "")),
				"hint": "ヒント：%s のあたりにいるらしい" % "・".join(areas),
				"rewards": _plain_rewards(tpl),
			})
	tpl = templates.get(TYPE_COMMISSION, {})
	if not tpl.is_empty():
		out.append({
			"offer_id": TYPE_COMMISSION, "type": TYPE_COMMISSION, "target": "",
			"title": str(tpl.get("title", "開発の委託")), "description": str(tpl.get("description", "")),
			"hint": "", "rewards": (tpl.get("rewards", {}) as Dictionary).duplicate(),
		})
	tpl = templates.get(TYPE_STAR, {})
	if not tpl.is_empty():
		out.append({
			"offer_id": "star", "type": TYPE_STAR, "target": "",
			"title": str(tpl.get("title", "流れ星を拾う")), "description": str(tpl.get("description", "")),
			"hint": "", "rewards": _plain_rewards(tpl),
		})
	for o in out:
		o["accepted"] = _offer_taken(o)
	return out


func get_offer(offer_id: String) -> Dictionary:
	for o in get_offers():
		if str(o.offer_id) == offer_id:
			return o
	return {}


func _plain_rewards(tpl: Dictionary) -> Dictionary:
	var r: Dictionary = tpl.get("rewards", {})
	return {"exp": int(r.get("exp", 0)), "gold": int(r.get("gold", 0))}


## 同じ募集をすでに受けているか（捜索は対象ごと、流れ星は1件まで。委託は何度でも）。
func _offer_taken(o: Dictionary) -> bool:
	match str(o.type):
		TYPE_SEARCH:
			return _find_active(TYPE_SEARCH, str(o.target)) != ""
		TYPE_STAR:
			return _find_active(TYPE_STAR) != ""
	return false


## 受注できるか。できなければ理由（できるなら ""）。
func can_accept_offer(offer_id: String) -> String:
	var o := get_offer(offer_id)
	if o.is_empty():
		return "そのクエストはありません。"
	if GameState.quests.size() >= max_active:
		return "同時に受けられるクエストは%d件までです。履歴の画面から破棄するか、達成してから受けてください。" % max_active
	match str(o.type):
		TYPE_SEARCH:
			if bool(o.accepted):
				return "このクエストはもう受けています。"
		TYPE_STAR:
			if bool(o.accepted):
				return "流れ星のクエストは同時に1件までです。"
	return ""


## 受注する。成功したらクエストの id、できなければ ""（理由はトーストに出す）。
func accept_offer(offer_id: String) -> String:
	var reason := can_accept_offer(offer_id)
	if reason != "":
		EventBus.toast(reason)
		return ""
	var o := get_offer(offer_id)
	var q := {
		"id": "q%d" % _next_seq(), "type": str(o.type), "title": str(o.title),
		"state": STATE_ACTIVE, "accepted_at": _now(), "finished_at": 0,
		"rewards": (o.rewards as Dictionary).duplicate(),
		"target": str(o.target), "task_id": "", "heroine": "", "tokens": -1, "log": [],
	}
	GameState.quests.append(q)
	if str(o.type) == TYPE_COMMISSION:
		_log_into(q, "システム", "system", "枠ができました。依頼の巻物をヒロインに渡すと、この枠と結びつきます。")
	EventBus.toast("クエスト「%s」を受けました！" % q.title)
	GameState.save_game()
	quest_accepted.emit(str(q.id), str(q.type))
	quests_changed.emit()
	return str(q.id)


func _next_seq() -> int:
	GameState.quest_seq += 1
	return GameState.quest_seq


func _now() -> int:
	return int(Time.get_unix_time_from_system())


# ---------------------------------------------------------------- 検索

func get_active_quests() -> Array[Dictionary]:
	return GameState.quests


func get_history() -> Array[Dictionary]:
	return GameState.quest_history


## 進行中と履歴から id で探す（無ければ空）。
func get_instance(quest_id: String) -> Dictionary:
	for q in GameState.quests:
		if str(q.id) == quest_id:
			return q
	for q in GameState.quest_history:
		if str(q.id) == quest_id:
			return q
	return {}


## 進行中の type（と target）のクエスト id（無ければ ""）。
func _find_active(type: String, target := "") -> String:
	for q in GameState.quests:
		if str(q.get("type", "")) == type and (target == "" or str(q.get("target", "")) == target):
			return str(q.id)
	return ""


func active_count() -> int:
	return GameState.quests.size()


# ---------------------------------------------------------------- 終了（達成・破棄）

## 進行中から外して履歴へ移す。
func _archive(q: Dictionary, state: String) -> void:
	GameState.quests.erase(q)
	q["state"] = state
	q["finished_at"] = _now()
	GameState.quest_history.append(q)
	while GameState.quest_history.size() > history_max:
		GameState.quest_history.pop_front()


## 達成して報酬を付ける。報酬は進行中のうちに1回だけ（履歴に移るので二重には付かない）。
func _complete(quest_id: String, exp_amount: int, gold_amount: int) -> Dictionary:
	var q := _active_instance(quest_id)
	if q.is_empty():
		return {}
	var granted := {"exp": exp_amount, "gold": gold_amount}
	q["granted"] = granted.duplicate()
	_archive(q, STATE_COMPLETED)
	GameState.add_gold(gold_amount)
	granted["levels"] = GameState.add_exp(exp_amount)
	EventBus.toast("クエスト達成！「%s」 EXP +%d / %d G" % [q.title, exp_amount, gold_amount])
	GameState.save_game()
	quest_completed.emit(quest_id, str(q.type), granted)
	quests_changed.emit()
	return granted


func _active_instance(quest_id: String) -> Dictionary:
	for q in GameState.quests:
		if str(q.id) == quest_id:
			return q
	return {}


## 破棄する（進行中のものだけ）。結びついた委託があれば、取り消しの入口を呼ぶ。
func abandon(quest_id: String) -> bool:
	var q := _active_instance(quest_id)
	if q.is_empty():
		return false
	var task_id := str(q.get("task_id", ""))
	if str(q.type) == TYPE_COMMISSION and task_id != "":
		_log_into(q, "システム", "system", "クエストを破棄しました。作業中のタスクを取り消します。")
		AgentBridge.cancel_commission(task_id)
	if str(q.type) == TYPE_STAR and quest_id == _star_quest_id:
		_clear_star()
	_archive(q, STATE_ABANDONED)
	EventBus.toast("クエスト「%s」を破棄しました。" % q.title)
	GameState.save_game()
	quest_abandoned.emit(quest_id)
	quests_changed.emit()
	return true


# ---------------------------------------------------------------- 捜索

func _on_heroine_met(heroine_id: String) -> void:
	for q in GameState.quests.duplicate():
		if str(q.type) == TYPE_SEARCH and str(q.target) == heroine_id:
			var r: Dictionary = q.rewards
			_complete(str(q.id), int(r.get("exp", 0)), int(r.get("gold", 0)))


# ---------------------------------------------------------------- 流れ星

func _on_area_changed(area_id: String, _spawn_id: String) -> void:
	_clear_star()
	var qid := _find_active(TYPE_STAR)
	if qid == "" or area_id in INDOOR_AREAS:
		return
	if rng.randf() < star_chance:
		_spawn_star(qid, area_id)


func _on_area_leaving(_area_id: String) -> void:
	_clear_star()


## 星を落とす。着地点はそのエリアの歩ける範囲（ぶらぶら歩く範囲）から、プレイヤーの少し先に選ぶ。
func _spawn_star(quest_id: String, area_id: String) -> void:
	var area: Node3D = SceneRouter.current_area
	if not is_instance_valid(area):
		return
	var star: Node3D = ShootingStar.new()
	star.setup(quest_id, _pick_star_position(area_id))
	area.add_child(star)
	_star = star
	_star_quest_id = quest_id
	star_fell.emit(area_id)


func _pick_star_position(area_id: String) -> Vector3:
	var rects: Array = NpcDirector.graph.wander_rects(area_id)
	var player := SceneRouter.get_player()
	var origin := player.global_position if player != null else Vector3.ZERO
	var best := Vector3(origin.x + 4.0, 0.05, origin.z)
	if rects.is_empty():
		return best
	var best_score := INF
	for i in 12:
		var r: Array = rects[_pos_rng.randi() % rects.size()]
		var pos := Vector3(_pos_rng.randf_range(float(r[0]), float(r[2])), 0.05, _pos_rng.randf_range(float(r[1]), float(r[3])))
		# 近すぎず遠すぎない（6m 前後）ところを選ぶ
		var score := absf(Vector2(pos.x - origin.x, pos.z - origin.z).length() - 6.0)
		if score < best_score:
			best_score = score
			best = pos
	return best


func _clear_star() -> void:
	if is_instance_valid(_star):
		var n := _star as Node
		if n.get_parent() != null:
			n.get_parent().remove_child(n)
		n.queue_free()
	_star = null
	_star_quest_id = ""


## いま落ちている星のノード（無ければ null）。
func get_star() -> Node3D:
	return _star if is_instance_valid(_star) and not _star.call("is_collected") else null


## 星を拾った。流れ星のクエストを達成にする。
func collect_star(quest_id: String) -> Dictionary:
	var q := _active_instance(quest_id)
	if q.is_empty() or str(q.type) != TYPE_STAR:
		return {}
	var r: Dictionary = q.rewards
	if quest_id == _star_quest_id:
		_star_quest_id = ""
	return _complete(quest_id, int(r.get("exp", 0)), int(r.get("gold", 0)))


# ---------------------------------------------------------------- 開発の委託（巻物を渡す以降の入口）

## まだ巻物と結びついていない委託の枠（無ければ ""）。古い順。
func find_open_commission() -> String:
	for q in GameState.quests:
		if str(q.type) == TYPE_COMMISSION and str(q.get("task_id", "")) == "":
			return str(q.id)
	return ""


## 巻物を渡すとき、空いている枠に task_id と担当を結びつける。枠が無ければ ""。
func bind_commission(task_id: String, heroine_id: String) -> String:
	var qid := find_open_commission()
	if qid == "" or task_id == "":
		return ""
	var q := _active_instance(qid)
	q["task_id"] = task_id
	q["heroine"] = heroine_id
	_log_into(q, "システム", "system", "%sが依頼を受け取りました。" % NpcDirector.heroine_name(heroine_id))
	GameState.save_game()
	quests_changed.emit()
	return qid


## task_id に結びついた進行中の委託の id（無ければ ""）。
func commission_for_task(task_id: String) -> String:
	if task_id == "":
		return ""
	for q in GameState.quests:
		if str(q.type) == TYPE_COMMISSION and str(q.get("task_id", "")) == task_id:
			return str(q.id)
	return ""


## 完了時：消費トークン数から報酬を付ける。同じ task_id の報酬は1回だけ。付与した報酬（無ければ空）。
func complete_commission(task_id: String, tokens: int) -> Dictionary:
	var qid := commission_for_task(task_id)
	if qid == "" or GameState.has_rewarded(task_id):
		return {}
	var q := _active_instance(qid)
	q["tokens"] = tokens
	var r := commission_rewards(tokens)
	GameState.mark_rewarded(task_id)
	return _complete(qid, int(r.exp), int(r.gold))


# ---------------------------------------------------------------- 対話ログ（保存先。中身は Hub から後で入る）

## ログを1件足す。kind は LOG_KINDS のどれか。
func append_log(quest_id: String, who: String, kind: String, text: String, at := -1) -> bool:
	var q := get_instance(quest_id)
	if q.is_empty() or not (kind in LOG_KINDS):
		return false
	_log_into(q, who, kind, text, at)
	return true


func _log_into(q: Dictionary, who: String, kind: String, text: String, at := -1) -> void:
	var log: Array = q.get("log", [])
	log.append({"t": at if at >= 0 else _now(), "who": who, "kind": kind, "text": text.left(MAX_LOG_TEXT)})
	while log.size() > MAX_LOG_ENTRIES:
		log.pop_front()
	q["log"] = log


## ログを丸ごと置き換える（Hub の history から作り直すとき）。
func set_log(quest_id: String, entries: Array) -> bool:
	var q := get_instance(quest_id)
	if q.is_empty():
		return false
	q["log"] = []
	for e in entries:
		if e is Dictionary and str(e.get("kind", "")) in LOG_KINDS:
			_log_into(q, str(e.get("who", "")), str(e.kind), str(e.get("text", "")), int(e.get("t", -1)))
	return true


func get_log(quest_id: String) -> Array:
	return (get_instance(quest_id).get("log", []) as Array).duplicate(true)


# ---------------------------------------------------------------- 表示用

static func type_label(type: String) -> String:
	match type:
		TYPE_SEARCH: return "捜索"
		TYPE_COMMISSION: return "委託"
		TYPE_STAR: return "流れ星"
	return type


static func state_label(q: Dictionary) -> String:
	match str(q.get("state", "")):
		STATE_ACTIVE:
			if str(q.get("type", "")) == TYPE_COMMISSION:
				var tid := str(q.get("task_id", ""))
				return Commission.state_text(tid) if tid != "" else "巻物待ち"
			return "進行中"
		STATE_COMPLETED: return "達成"
		STATE_ABANDONED: return "破棄"
	return ""


## 報酬の説明（委託は式のまま、達成後は実際に付いた値）。
static func reward_text(q: Dictionary) -> String:
	var g: Variant = q.get("granted")
	if g is Dictionary:
		return "EXP %d ／ %d G" % [int(g.get("exp", 0)), int(g.get("gold", 0))]
	var r: Dictionary = q.get("rewards", {})
	if str(q.get("type", "")) == TYPE_COMMISSION:
		return "EXP %d＋消費トークン%dごとに1 ／ %d G" % [int(r.get("base_exp", 100)), int(r.get("tokens_per_exp", 1000)), int(r.get("gold", 100))]
	return "EXP %d ／ %d G" % [int(r.get("exp", 0)), int(r.get("gold", 0))]


## 時刻（unix 秒）を「月/日 時:分」に。0 なら「―」。
static func format_time(unix: int) -> String:
	if unix <= 0:
		return "―"
	var t := unix + int(Time.get_time_zone_from_system().get("bias", 0)) * 60
	var d := Time.get_datetime_dict_from_unix_time(t)
	return "%02d/%02d %02d:%02d" % [int(d.month), int(d.day), int(d.hour), int(d.minute)]


func _worker_display_name(quest_id: String) -> String:
	var w := str(_by_id.get(quest_id, {}).get("worker_npc", ""))
	return WORKER_NAMES.get(w, w)


## 作業NPCの表示名。
const WORKER_NAMES := {"sora": "ソラ", "kohaku": "コハク"}
