extends Node
## クエストの読み込み・受注・進行・報酬付与。
## 受注すると AgentBridge にタスクを依頼し、成功したら EXP とゴールドを付与してオートセーブする。
## 組み込みのクエスト（data/quests.json）に、Hub の welcome で届いたクエスト（id は "hub:<Hub 側の id>"）を混ぜる。
## 報酬は task_id ごとに1回だけ（GameState.rewarded_tasks）。

signal quest_started(quest_id: String, task_id: String)
signal quest_progress(quest_id: String, pct: float, step: String)
signal quest_said(quest_id: String, text: String)
## status: "success" | "failure" | "cancelled"。rewards は付与した報酬（成功時のみ中身あり）。
signal quest_finished(quest_id: String, status: String, summary: String, rewards: Dictionary)
## Hub の承認待ちになった／承認されて動き出した。
signal quest_awaiting_approval(quest_id: String)
signal quest_running(quest_id: String)
## 一覧（Hub のクエストを含む）が変わった。
signal quests_changed

const QUESTS_PATH := "res://data/quests.json"

const HUB_PREFIX := "hub:"

var quests: Array[Dictionary] = []
var _builtin: Array[Dictionary] = []
var hub_quests: Array[Dictionary] = []
var _stubs: Dictionary = {}   # 一覧に無い Hub タスクの仮のクエスト
var _by_id: Dictionary = {}
var _active: Dictionary = {}   # quest_id -> task_id
var _task_to_quest: Dictionary = {}


func _ready() -> void:
	load_quests()
	AgentBridge.task_progress.connect(_on_task_progress)
	AgentBridge.task_said.connect(_on_task_said)
	AgentBridge.task_finished.connect(_on_task_finished)
	AgentBridge.task_started.connect(_on_task_started)
	AgentBridge.task_adopted.connect(_on_task_adopted)
	AgentBridge.approval_requested.connect(_on_approval_requested)
	HubClient.welcomed.connect(_on_hub_welcome)


func load_quests(path: String = QUESTS_PATH) -> void:
	_builtin.clear()
	var text := FileAccess.get_file_as_string(path)
	var data: Variant = JSON.parse_string(text) if text != "" else null
	if not (data is Array):
		push_warning("[QuestManager] %s を読めませんでした" % path)
		return
	for q in data:
		if q is Dictionary and q.has("id"):
			var quest: Dictionary = q
			_builtin.append(quest)
	_rebuild()


func _rebuild() -> void:
	quests.clear()
	_by_id.clear()
	for q in _builtin:
		quests.append(q)
	for q in hub_quests:
		quests.append(q)
	for q in quests:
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


func _worker_display_name(quest_id: String) -> String:
	var w := str(_by_id.get(quest_id, {}).get("worker_npc", ""))
	return WORKER_NAMES.get(w, w)


## 作業NPCの表示名。
const WORKER_NAMES := {"sora": "ソラ", "kohaku": "コハク"}
