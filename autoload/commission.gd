extends Node
## 開発の委託（クエストタイプ2）のゲーム側の流れ（Hub v3。docs/design/agent-workflow.md §2.4・§2.5・§4・§5）。
##
##   巻物を渡す（submit → 最初の approval に答える）→ ヒロインが工房で作業 → 質問があれば本人が来て聞く
##   → 完成した巻物を手渡し（result_ready）→ レビュー（approve で報酬 / revise で差し戻し）→ result → ack
##
## - Hub の状態（snapshot とイベント）をタスクごとに持ち、NpcDirector.set_task で「やりたいこと」に変える。
## - 報酬は QuestManager.complete_commission（task_id ごとに1回）。ack は報酬を付けたあとに送る。
## - 質問・納品・レビューの画面は scenes/ui/commission_ui.gd。ここは状態と Hub への送受信だけを持つ。
## - 対話ログの全文は Hub の history から取る。セーブには上限つきの写しだけを置く（SAVE_LOG_*）。

signal task_changed(task_id: String)
signal log_changed(task_id: String)

const ACTIVE_STATES := ["waiting_input", "running", "verifying", "awaiting_review"]
const TERMINAL := ["success", "failure", "cancelled"]
const SUBMIT_TIMEOUT_SEC := 10.0
## セーブに残す対話ログの上限（全文は Hub の history から取る）。
const SAVE_LOG_ENTRIES := 100
const SAVE_LOG_TEXT := 400
## 完成した巻物（所持品）に持つ成果の各項目の上限。
const SAVE_RESULT_TEXT := 1500
const REVISE_MAX := 4000
const FULL_LOG_KEEP := 8

## task_id -> { id, heroine, state, round, question, ready, usage, step, answered, approving, quest_id }
var tasks: Dictionary = {}
## テスト用：submit の params に入れる（mock のシナリオ指定。mock 以外の Hub は読まない）。
var debug_params: Dictionary = {}

var _answered: Dictionary = {}      # question_id -> true
var _pending: Dictionary = {}       # 渡している最中の task_id -> { heroine, scroll_id, project, done, error, question }
var _full_logs: Dictionary = {}     # task_id -> Hub の対話ログ（全文。メモリだけ）
var _full_order: Array[String] = []
var _seq := 0


func _ready() -> void:
	HubClient.snapshot_received.connect(_on_snapshot)
	HubClient.event_received.connect(_on_event)
	HubClient.question_received.connect(_on_question)
	HubClient.result_ready_received.connect(_on_result_ready)
	HubClient.history_received.connect(_on_history)
	HubClient.error_received.connect(_on_error)
	AgentBridge.commission_cancel_requested.connect(_on_cancel_requested)
	NpcDirector.interaction_started.connect(_on_interaction_started)
	GameState.inventory_changed.connect(_on_inventory_changed)


## メモリ上の状態を捨てる（テストの初期化・再起動の模擬）。セーブと Hub には触らない。
func reset() -> void:
	tasks.clear()
	_answered.clear()
	_pending.clear()
	_full_logs.clear()
	_full_order.clear()
	debug_params = {}


func get_task(task_id: String) -> Dictionary:
	return (tasks[task_id] as Dictionary).duplicate(true) if tasks.has(task_id) else {}


## ヒロインの委託中のタスク（無ければ空）。
func task_of_heroine(heroine_id: String) -> Dictionary:
	for id in tasks:
		if str(tasks[id].heroine) == heroine_id:
			return (tasks[id] as Dictionary).duplicate(true)
	return {}


# ---------------------------------------------------------------- 巻物を渡す

## 依頼の巻物を持っているか（渡す話を出すか）。
func can_offer() -> bool:
	return not request_scrolls().is_empty()


func request_scrolls() -> Array:
	var out: Array = []
	for s in GameState.scrolls:
		if str(s.get("item_id", "request_scroll")) == "request_scroll":
			out.append(s)
	return out


## 渡せない理由（ヒロインのセリフ）。渡せるなら ""。
func handover_reason(heroine_id: String) -> String:
	if not HubClient.is_ready() or HubClient.protocol < 3:
		return "ごめんなさい、いまは作業場（Hub）とつながっていなくて、依頼を受け取れないの。つながったらまた来てね。"
	if not HubClient.has_heroine(heroine_id):
		return "ごめんね、わたしはまだ作業場の担当に入っていないみたい。Hub の設定を見てみてね。"
	if QuestManager.find_open_commission() == "":
		return "依頼の巻物を渡したいのね。でも「開発の委託」を受けていないみたい。掲示板で受けてから来てね。"
	if is_busy(heroine_id):
		return "ごめんなさい、いまは別のお仕事にかかりきりなの。終わったらまた来てね。"
	if HubClient.projects.is_empty():
		return "取り組むプロジェクトが Hub に登録されていないみたい。Hub の設定の [projects] を見てみてね。"
	return ""


func is_busy(heroine_id: String) -> bool:
	if not task_of_heroine(heroine_id).is_empty():
		return true
	for q in GameState.quests:
		if str(q.type) == QuestManager.TYPE_COMMISSION and str(q.get("heroine", "")) == heroine_id and str(q.get("task_id", "")) != "":
			return true
	for id in _pending:
		if str(_pending[id].heroine) == heroine_id:
			return true
	return false


## 担当に割り当てられているエージェントの表示名（Hub の welcome から）。
func agent_name_of(heroine_id: String) -> String:
	var agent_id := ""
	for h in HubClient.heroines:
		if h is Dictionary and str(h.get("id", "")) == heroine_id:
			agent_id = str(h.get("agent", ""))
	for a in HubClient.hub_agents:
		if a is Dictionary and str(a.get("id", "")) == agent_id:
			return str(a.get("name", agent_id))
	return agent_id


## v3 の submit を送り、最初の質問（approval）が来るまで待つ。まだ巻物は消費しない。
## 戻り値：{ ok, task_id, question（approval の質問）} か { ok: false, reason }。
func submit(scroll_id: String, heroine_id: String, project_id: String) -> Dictionary:
	var reason := handover_reason(heroine_id)
	if reason != "":
		return {"ok": false, "reason": reason}
	var scroll := GameState.get_scroll(scroll_id)
	if scroll.is_empty() or str(scroll.get("item_id", "request_scroll")) != "request_scroll":
		return {"ok": false, "reason": "その巻物が見つかりません。"}
	var known := false
	for p in HubClient.projects:
		if p is Dictionary and str(p.get("id", "")) == project_id:
			known = true
	if not known:
		return {"ok": false, "reason": "そのプロジェクトは Hub に登録されていません。"}
	var task_id := _new_task_id()
	var msg := {"type": "submit", "task_id": task_id, "quest_id": QuestManager.find_open_commission(),
			"agent": heroine_id, "project": project_id, "prompt": str(scroll.get("prompt", ""))}
	if not debug_params.is_empty():
		msg["params"] = debug_params.duplicate(true)
	_pending[task_id] = {"heroine": heroine_id, "scroll_id": scroll_id, "project": project_id,
			"done": false, "error": "", "question": {}}
	if HubClient.send_json(msg) != OK:
		_pending.erase(task_id)
		return {"ok": false, "reason": "ごめんなさい、作業場に届けられなかったみたい。もう一度試してね。"}
	var waited := 0.0
	while waited < SUBMIT_TIMEOUT_SEC and not bool(_pending[task_id].done):
		await get_tree().process_frame
		waited += get_process_delta_time()
	var p: Dictionary = _pending[task_id]
	if not bool(p.done):
		_pending.erase(task_id)
		HubClient.send_json({"type": "cancel", "task_id": task_id})
		return {"ok": false, "reason": "作業場から返事がありませんでした。"}
	if str(p.error) != "":
		_pending.erase(task_id)
		return {"ok": false, "reason": "作業場に断られました：%s" % str(p.error)}
	return {"ok": true, "task_id": task_id, "question": (p.question as Dictionary).duplicate(true)}


## 最初の質問（approval）に答える。許可ならここで巻物を消費して枠に結びつける。
func decide_start(task_id: String, allow: bool) -> Dictionary:
	if not _pending.has(task_id) or not bool(_pending[task_id].done):
		return {"ok": false, "reason": "いま答えられる質問がありません。"}
	var p: Dictionary = _pending[task_id]
	var q: Dictionary = p.question
	if q.is_empty():
		# 最初の確認の無い設定の Hub：submit のあと、そのまま作業が始まっている
		if not allow:
			HubClient.send_json({"type": "cancel", "task_id": task_id})
	else:
		var err := HubClient.send_json({"type": "answer", "task_id": task_id, "question_id": str(q.get("question_id", "")),
				"option_id": "allow" if allow else "deny"})
		if err != OK:
			return {"ok": false, "reason": "Hub に接続されていないため送れません。つながってからもう一度試してください。"}
		_answered[str(q.get("question_id", ""))] = true
	_pending.erase(task_id)
	if not allow:
		return {"ok": true, "allowed": false}
	var heroine := str(p.heroine)
	var scroll := GameState.get_scroll(str(p.scroll_id))
	var prompt := str(scroll.get("prompt", ""))
	GameState.remove_scroll(str(p.scroll_id))
	var qid := QuestManager.bind_commission(task_id, heroine)
	if qid != "":
		var inst := QuestManager.get_instance(qid)
		inst["prompt"] = prompt.left(Items.PROMPT_MAX_LENGTH)
		inst["project"] = str(p.project)
		QuestManager.append_log(qid, GameState.player_name if GameState.player_name != "" else "あなた", "prompt", prompt.left(SAVE_LOG_TEXT))
	tasks[task_id] = _new_task(task_id, heroine, "running", qid)
	_sync_npc(task_id)
	GameState.save_game()
	task_changed.emit(task_id)
	QuestManager.quests_changed.emit()
	return {"ok": true, "allowed": true, "quest_id": qid}


func _new_task(task_id: String, heroine: String, state: String, quest_id: String) -> Dictionary:
	return {"id": task_id, "heroine": heroine, "state": state, "round": 1, "question": {}, "ready": {},
			"usage": {}, "step": "", "answered": false, "approving": false, "quest_id": quest_id}


func _new_task_id() -> String:
	_seq += 1
	var rng := RandomNumberGenerator.new()
	rng.randomize()
	return "g%d-%04x%02d" % [int(Time.get_unix_time_from_system()), rng.randi() & 0xffff, _seq % 100]


# ---------------------------------------------------------------- 質問に答える

## 答えられるか確かめる。問題なければ ""。option_id か text のどちらか（allow_text のとき）が要る。
func answer_reason(task_id: String, option_id: String, text: String) -> String:
	var t: Dictionary = tasks.get(task_id, {})
	if t.is_empty() or str(t.state) != "waiting_input" or (t.question as Dictionary).is_empty():
		return "いま答えられる質問がありません。"
	var q: Dictionary = t.question
	if option_id != "":
		var ok := false
		for o in q.get("options", []):
			if o is Dictionary and str(o.get("id", "")) == option_id:
				ok = true
		return "" if ok else "その選択肢はありません。"
	if text.strip_edges() == "":
		return "選ぶか、答えを書いてください。"
	if not bool(q.get("allow_text", false)):
		return "この質問には選んで答えてください。"
	return ""


func answer(task_id: String, option_id: String, text := "") -> Dictionary:
	var reason := answer_reason(task_id, option_id, text)
	if reason != "":
		return {"ok": false, "reason": reason}
	var t: Dictionary = tasks[task_id]
	var q: Dictionary = t.question
	var msg := {"type": "answer", "task_id": task_id, "question_id": str(q.get("question_id", ""))}
	if option_id != "":
		msg["option_id"] = option_id
	if text.strip_edges() != "" and bool(q.get("allow_text", false)):
		msg["text"] = text.strip_edges()
	if HubClient.send_json(msg) != OK:
		return {"ok": false, "reason": "Hub に接続されていないため送れません。つながってからもう一度試してください。"}
	_answered[str(q.get("question_id", ""))] = true
	t["answered"] = true
	t["question"] = {}
	t["state"] = "running"
	_sync_npc(task_id)
	task_changed.emit(task_id)
	return {"ok": true}


# ---------------------------------------------------------------- 納品・レビュー

## 完成した巻物を持っているか（このラウンドの分）。
func has_result_scroll(task_id: String, round_no := -1) -> bool:
	for s in GameState.scrolls:
		if str(s.get("item_id", "")) == "result_scroll" and str(s.get("task_id", "")) == task_id \
				and (round_no < 0 or int(s.get("round", 0)) == round_no):
			return true
	return false


func result_scroll_of(task_id: String) -> Dictionary:
	for s in GameState.scrolls:
		if str(s.get("item_id", "")) == "result_scroll" and str(s.get("task_id", "")) == task_id:
			return s
	return {}


## 手渡しされた完成した巻物を所持品に入れる（このラウンドの分が無ければ）。入れたら true。
func receive_result(task_id: String) -> bool:
	var t: Dictionary = tasks.get(task_id, {})
	if t.is_empty() or str(t.state) != "awaiting_review":
		return false
	var rnd := int(t.round)
	if has_result_scroll(task_id, rnd):
		_sync_npc(task_id)
		return false
	var r: Dictionary = t.ready
	var quest := QuestManager.get_instance(str(t.quest_id))
	var scroll := GameState.add_scroll({
		"item_id": "result_scroll",
		"title": str(quest.get("title", "委託")),
		"task_id": task_id,
		"round": rnd,
		"prompt": str(r.get("summary", "")).left(SAVE_RESULT_TEXT),
		"created_at": int(Time.get_unix_time_from_system()),
		"result": _capped_result(r),
	})
	if scroll.is_empty():
		EventBus.toast("巻物をこれ以上持てません。所持品を整理してください。")
		return false
	GameState.save_game()
	_sync_npc(task_id)
	task_changed.emit(task_id)
	return true


func _capped_result(r: Dictionary) -> Dictionary:
	var acc: Variant = r.get("acceptance")
	var out := {
		"summary": str(r.get("summary", "")).left(SAVE_RESULT_TEXT),
		"branch": str(r.get("branch", "")).left(200),
		"worktree": str(r.get("worktree", "")).left(400),
		"diff_stat": str(r.get("diff_stat", "")).left(SAVE_RESULT_TEXT),
		"usage": (r.get("usage", {}) as Dictionary).duplicate() if r.get("usage") is Dictionary else {},
	}
	if acc is Dictionary:
		out["acceptance"] = {"ok": bool(acc.get("ok", false)), "tail": str(acc.get("tail", "")).left(SAVE_RESULT_TEXT)}
	return out


## レビューを確定する。approve は成果を受け入れる、revise は text の修正点つきで差し戻す。
func review(task_id: String, decision: String, text := "") -> Dictionary:
	var t: Dictionary = tasks.get(task_id, {})
	if t.is_empty() or str(t.state) != "awaiting_review":
		return {"ok": false, "reason": "いまレビューできる成果がありません。"}
	if decision != "approve" and decision != "revise":
		return {"ok": false, "reason": "approve か revise を選んでください。"}
	var body := text.strip_edges()
	if decision == "revise":
		if body == "":
			return {"ok": false, "reason": "直してほしいところを書いてください。"}
		if body.length() > REVISE_MAX:
			return {"ok": false, "reason": "長すぎます（%d / %d 文字）。" % [body.length(), REVISE_MAX]}
	if bool(t.approving) and decision == "approve":
		return {"ok": true}
	var msg := {"type": "review", "task_id": task_id, "decision": decision}
	if decision == "revise":
		msg["text"] = body
	if HubClient.send_json(msg) != OK:
		return {"ok": false, "reason": "Hub に接続されていないため送れません。つながってからもう一度試してください。"}
	if decision == "approve":
		t["approving"] = true
	else:
		_remove_result_scrolls(task_id)
		t["state"] = "running"
		t["round"] = int(t.round) + 1
		t["ready"] = {}
		t["answered"] = false
	_sync_npc(task_id)
	task_changed.emit(task_id)
	return {"ok": true}


func _remove_result_scrolls(task_id: String) -> void:
	for s in GameState.scrolls.duplicate():
		if str(s.get("item_id", "")) == "result_scroll" and str(s.get("task_id", "")) == task_id:
			GameState.remove_scroll(str(s.id))


## 消費トークン数（不明なら 0）。
static func tokens_of(usage: Variant) -> int:
	if usage is Dictionary and bool(usage.get("known", false)):
		return maxi(int(usage.get("total_tokens", 0)), 0)
	return 0


static func tokens_text(usage: Variant) -> String:
	if usage is Dictionary and bool(usage.get("known", false)):
		return "%d" % maxi(int(usage.get("total_tokens", 0)), 0)
	return "不明"


# ---------------------------------------------------------------- 取り消し・終了

func _on_cancel_requested(task_id: String) -> void:
	if tasks.has(task_id):
		var heroine := str(tasks[task_id].heroine)
		tasks.erase(task_id)
		NpcDirector.set_task(heroine, {})
		task_changed.emit(task_id)
	_remove_result_scrolls(task_id)
	if HubClient.is_ready():
		HubClient.send_json({"type": "cancel", "task_id": task_id})
	# 送れなかったときは、再接続の snapshot で「結びつくクエストが無い」タスクとして取り消す


## Hub が終わりを知らせた（result か snapshot の終端）。報酬 → ack の順。
func _finalize(task_id: String, status: String, summary: String, usage: Variant) -> void:
	var qid := QuestManager.commission_for_task(task_id)
	var t: Dictionary = tasks.get(task_id, {})
	var heroine := str(t.get("heroine", ""))
	if qid == "":
		_forget(task_id, heroine)
		HubClient.ack(task_id)   # 破棄済み・結びつきなし。ack だけ返す
		return
	var q := QuestManager.get_instance(qid)
	if heroine == "":
		heroine = str(q.get("heroine", ""))
	var u: Variant = usage if usage is Dictionary and not (usage as Dictionary).is_empty() else t.get("usage", {})
	if status == "success":
		request_history(task_id)   # 達成後のログの写しのために先に頼む（届くのは達成のあとでもよい）
		var tokens := tokens_of(u)
		_remove_result_scrolls(task_id)
		QuestManager.complete_commission(task_id, tokens)
	else:
		_release(qid, status, summary)
	_forget(task_id, heroine)
	HubClient.ack(task_id)


func _forget(task_id: String, heroine: String) -> void:
	tasks.erase(task_id)
	if heroine != "":
		NpcDirector.set_task(heroine, {})
	task_changed.emit(task_id)


## 失敗・取り消しで終わった委託：枠を「巻物待ち」に戻し、巻物を返す。
func _release(quest_id: String, status: String, summary: String) -> void:
	var q := QuestManager.get_instance(quest_id)
	if q.is_empty():
		return
	var label := "失敗しました" if status == "failure" else "取り消されました"
	QuestManager.append_log(quest_id, "システム", "system", ("%s：%s" % [label, summary]).left(SAVE_LOG_TEXT))
	var prompt := str(q.get("prompt", ""))
	var task_id := str(q.get("task_id", ""))
	q["task_id"] = ""
	q["heroine"] = ""
	_remove_result_scrolls(task_id)
	if prompt != "":
		GameState.add_scroll({"item_id": "request_scroll", "title": Items.make_title(prompt), "prompt": prompt,
				"created_at": int(Time.get_unix_time_from_system())})
	EventBus.toast("依頼は%s。巻物を返してもらいました。" % label)
	GameState.save_game()
	QuestManager.quests_changed.emit()


# ---------------------------------------------------------------- Hub からの知らせ

func _on_snapshot(list: Array) -> void:
	var seen := {}
	for e in list:
		if not (e is Dictionary) or str(e.get("heroine", "")) == "":
			continue
		var id := str(e.get("task_id", ""))
		if id == "":
			continue
		seen[id] = true
		var status := str(e.get("status", ""))
		if _pending.has(id):
			continue   # 渡している最中（approval に答える前）
		if status in TERMINAL:
			_finalize(id, status, str(e.get("summary", "")), e.get("usage", {}))
			continue
		var qid := QuestManager.commission_for_task(id)
		if qid == "":
			HubClient.send_json({"type": "cancel", "task_id": id})   # 結びつくクエストが無い（破棄済みなど）
			continue
		var t: Dictionary = tasks.get(id, {})
		if t.is_empty():
			t = _new_task(id, str(e.get("heroine", "")), status, qid)
			tasks[id] = t
		t["state"] = status
		t["round"] = maxi(int(e.get("round", 1)), 1)
		t["step"] = str(e.get("step", ""))
		t["usage"] = e.get("usage", {})
		t["question"] = {}
		t["ready"] = {}
		if e.get("pending_question") is Dictionary and status == "waiting_input":
			t["question"] = (e.pending_question as Dictionary).duplicate(true)
			t["answered"] = _answered.has(str(t.question.get("question_id", "")))
		elif status == "awaiting_review" and e.get("result_ready") is Dictionary:
			t["ready"] = (e.result_ready as Dictionary).duplicate(true)
			t["answered"] = false
		else:
			t["answered"] = false
		t["approving"] = bool(t.get("approving", false)) and status == "awaiting_review"
		_sync_npc(id)
		task_changed.emit(id)
	# Hub が知らない委託（Hub のデータが消えた等）は失敗として枠に戻す
	for q in GameState.quests.duplicate():
		var tid := str(q.get("task_id", ""))
		if str(q.type) == QuestManager.TYPE_COMMISSION and tid != "" and not seen.has(tid) and not _pending.has(tid):
			var heroine := str(q.get("heroine", ""))
			_release(str(q.id), "failure", "Hub にこの依頼が残っていませんでした。")
			_forget(tid, heroine)
	for id in tasks.keys():
		if not seen.has(id):
			_forget(str(id), str(tasks[id].heroine))


func _on_event(msg: Dictionary) -> void:
	var id := str(msg.get("task_id", ""))
	var t: Dictionary = tasks.get(id, {})
	match str(msg.get("type", "")):
		"started":
			if _pending.has(id) and not bool(_pending[id].done):
				_pending[id]["done"] = true   # 最初の確認なしで始まった
				return
			if t.is_empty():
				return
			t["state"] = "running"
			t["round"] = maxi(int(msg.get("round", t.round)), 1)
			t["question"] = {}
			t["ready"] = {}
			_sync_npc(id)
			task_changed.emit(id)
		"progress":
			if not t.is_empty():
				t["step"] = str(msg.get("step", ""))
				if str(t.state) in ["waiting_input"] and (t.question as Dictionary).is_empty():
					t["state"] = "running"
				task_changed.emit(id)
		"result":
			if _pending.has(id):
				return
			_finalize(id, str(msg.get("status", "")), str(msg.get("summary", "")), msg.get("usage", {}))


func _on_question(msg: Dictionary) -> void:
	var id := str(msg.get("task_id", ""))
	if _pending.has(id):
		var p: Dictionary = _pending[id]
		if not bool(p.done) and str(msg.get("kind", "")) == "approval":
			p["question"] = msg.duplicate(true)
			p["done"] = true
		return
	var t: Dictionary = tasks.get(id, {})
	if t.is_empty():
		return
	t["state"] = "waiting_input"
	t["question"] = msg.duplicate(true)
	t["answered"] = _answered.has(str(msg.get("question_id", "")))
	_sync_npc(id)
	task_changed.emit(id)


func _on_result_ready(msg: Dictionary) -> void:
	var id := str(msg.get("task_id", ""))
	var t: Dictionary = tasks.get(id, {})
	if t.is_empty():
		return
	t["state"] = "awaiting_review"
	t["round"] = maxi(int(msg.get("round", t.round)), 1)
	t["ready"] = msg.duplicate(true)
	t["usage"] = msg.get("usage", {})
	t["question"] = {}
	t["answered"] = false
	t["approving"] = false
	_sync_npc(id)
	task_changed.emit(id)


func _on_error(msg: Dictionary) -> void:
	var id := str(msg.get("task_id", ""))
	if _pending.has(id) and not bool(_pending[id].done):
		_pending[id]["error"] = str(msg.get("message", "（理由不明）"))
		_pending[id]["done"] = true


# ---------------------------------------------------------------- NPC への反映

func _sync_npc(task_id: String) -> void:
	var t: Dictionary = tasks.get(task_id, {})
	if t.is_empty():
		return
	var received := bool(t.approving) or has_result_scroll(task_id, int(t.round))
	NpcDirector.set_task(str(t.heroine), {"id": task_id, "state": str(t.state),
			"answered": bool(t.answered), "received": received})


func _on_inventory_changed() -> void:
	# 完成した巻物を手放した／受け取ったときの NPC の予定を直す
	for id in tasks:
		if str(tasks[id].state) == "awaiting_review":
			_sync_npc(str(id))


func _on_interaction_started(heroine_id: String, kind: String) -> void:
	var t := task_of_heroine(heroine_id)
	if t.is_empty():
		return   # 委託とは関係ない質問・納品（auto_finish に任せる）
	NpcDirector.hold_interaction(heroine_id)
	var ui: Node = get_tree().get_first_node_in_group("ui_root")
	if ui == null or ui.get("commission") == null:
		if kind == "deliver":
			receive_result(str(t.id))
		NpcDirector.finish_interaction(heroine_id)
		return
	if kind == "ask":
		await ui.commission.open_question(str(t.id))
	else:
		await ui.commission.hand_in(str(t.id))
	NpcDirector.finish_interaction(heroine_id)


# ---------------------------------------------------------------- 表示用

## 委託の状態の言葉（作業中・質問あり・納品待ち・レビュー待ち）。
func state_text(task_id: String) -> String:
	var t: Dictionary = tasks.get(task_id, {})
	if t.is_empty():
		return "作業中"
	match str(t.state):
		"waiting_input":
			return "作業中" if bool(t.answered) else "質問あり"
		"awaiting_review":
			return "レビュー待ち" if (bool(t.approving) or has_result_scroll(task_id, int(t.round))) else "納品待ち"
	return "作業中"


# ---------------------------------------------------------------- 対話ログ

## Hub に対話ログを頼む（届くと log_changed）。送れなければ false。
func request_history(task_id: String) -> bool:
	if task_id == "" or not HubClient.is_ready():
		return false
	return HubClient.send_json({"type": "history", "task_id": task_id}) == OK


## クエストの対話ログ（表示用）。Hub から取れた全文があればそれ、無ければセーブの写し。
func display_log(q: Dictionary) -> Array:
	var tid := str(q.get("task_id", ""))
	if tid != "" and _full_logs.has(tid):
		return (_full_logs[tid] as Array).duplicate()
	return (q.get("log", []) as Array).duplicate()


func has_full_log(task_id: String) -> bool:
	return _full_logs.has(task_id)


func _on_history(msg: Dictionary) -> void:
	var id := str(msg.get("task_id", ""))
	var entries: Array = []
	for e in msg.get("entries", []):
		if not (e is Dictionary):
			continue
		var kind := str(e.get("kind", "system"))
		entries.append({"t": int(e.get("ts", 0)), "who": _who(str(e.get("actor", ""))),
				"kind": kind if kind in QuestManager.LOG_KINDS else "system", "text": str(e.get("text", ""))})
	_full_logs[id] = entries
	_full_order.erase(id)
	_full_order.append(id)
	while _full_order.size() > FULL_LOG_KEEP:
		_full_logs.erase(_full_order.pop_front())
	var qid := _quest_of_task(id)
	if qid != "":
		QuestManager.set_log(qid, _capped_log(entries))
	log_changed.emit(id)


func _who(actor: String) -> String:
	if actor == "player":
		return GameState.player_name if GameState.player_name != "" else "あなた"
	if actor == "hub" or actor == "":
		return "Hub"
	return actor


## セーブ用の写し：先頭（依頼）と最後の方だけ、1件ごとに短く。
static func _capped_log(entries: Array) -> Array:
	var kept: Array = []
	if entries.size() > SAVE_LOG_ENTRIES:
		kept.append(entries[0])
		kept.append_array(entries.slice(entries.size() - (SAVE_LOG_ENTRIES - 1)))
	else:
		kept = entries.duplicate()
	var out: Array = []
	for e in kept:
		var text := str(e.text)
		if text.length() > SAVE_LOG_TEXT:
			text = text.left(SAVE_LOG_TEXT - 1) + "…"
		out.append({"t": int(e.t), "who": e.who, "kind": e.kind, "text": text})
	return out


## task_id に結びついたクエスト（進行中でも履歴でも）。
func _quest_of_task(task_id: String) -> String:
	for q in GameState.quests:
		if str(q.get("task_id", "")) == task_id:
			return str(q.id)
	for q in GameState.quest_history:
		if str(q.get("task_id", "")) == task_id:
			return str(q.id)
	return ""
