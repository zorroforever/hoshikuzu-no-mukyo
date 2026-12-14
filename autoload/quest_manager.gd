extends Node
## クエストの読み込み・受注・進行・報酬付与。
## 受注すると AgentBridge にタスクを依頼し、成功したら EXP とゴールドを付与してオートセーブする。

signal quest_started(quest_id: String, task_id: String)
signal quest_progress(quest_id: String, pct: float, step: String)
signal quest_said(quest_id: String, text: String)
## status: "success" | "failure" | "cancelled"。rewards は付与した報酬（成功時のみ中身あり）。
signal quest_finished(quest_id: String, status: String, summary: String, rewards: Dictionary)

const QUESTS_PATH := "res://data/quests.json"

var quests: Array[Dictionary] = []
var _by_id: Dictionary = {}
var _active: Dictionary = {}   # quest_id -> task_id
var _task_to_quest: Dictionary = {}


func _ready() -> void:
	load_quests()
	AgentBridge.task_progress.connect(_on_task_progress)
	AgentBridge.task_said.connect(_on_task_said)
	AgentBridge.task_finished.connect(_on_task_finished)


func load_quests(path: String = QUESTS_PATH) -> void:
	quests.clear()
	_by_id.clear()
	var text := FileAccess.get_file_as_string(path)
	var data: Variant = JSON.parse_string(text) if text != "" else null
	if not (data is Array):
		push_warning("[QuestManager] %s を読めませんでした" % path)
		return
	for q in data:
		if q is Dictionary and q.has("id"):
			var quest: Dictionary = q
			quests.append(quest)
			_by_id[str(quest.id)] = quest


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
		if str(_by_id[qid].get("worker_npc", "")) == worker_id:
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
	var task_id := AgentBridge.start_task(str(q.get("agent_id", "")), params, {"quest_id": quest_id})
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


func _on_task_finished(task_id: String, status: String, summary: String) -> void:
	if not _task_to_quest.has(task_id):
		return
	var qid: String = _task_to_quest[task_id]
	_task_to_quest.erase(task_id)
	_active.erase(qid)
	var q: Dictionary = _by_id.get(qid, {})
	var granted := {}
	match status:
		"success":
			var rewards: Dictionary = q.get("rewards", {})
			granted = {"exp": int(rewards.get("exp", 0)), "gold": int(rewards.get("gold", 0))}
			GameState.add_gold(granted.gold)
			granted["levels"] = GameState.add_exp(granted.exp)
			GameState.set_flag("quest_done:" + qid, completed_count(qid) + 1)
			GameState.save_game()
			EventBus.toast("クエスト達成！「%s」 EXP +%d / %d G" % [q.get("title", ""), granted.exp, granted.gold])
		"failure":
			EventBus.toast("クエスト失敗…「%s」 もう一度受注できます。" % q.get("title", ""))
		_:
			EventBus.toast("「%s」を取り消しました。" % q.get("title", ""))
	if summary != "":
		EventBus.log_line(_worker_display_name(qid), summary)
	quest_finished.emit(qid, status, summary, granted)


func _worker_display_name(quest_id: String) -> String:
	var w := str(_by_id.get(quest_id, {}).get("worker_npc", ""))
	return WORKER_NAMES.get(w, w)


## 作業NPCの表示名。
const WORKER_NAMES := {"sora": "ソラ", "kohaku": "コハク"}
