extends Node
## ゲームとエージェントの橋渡し。プロトコルは docs/agent-protocol.md。
##
## - バックエンドは data/agents.json の backend で選ぶ（"mock" | "process" | "hub"）。
##   BACKENDS に足せば差し替えられる。"hub" は Agent Hub（WebSocket、autoload/hub_client.gd）。
##   Hub のタスクは正が Hub 側にある。切断・ゲームの再起動をまたいで、snapshot から状態を戻す。
## - どのバックエンドの出力も「1行1JSON」として _on_line() の一か所で解釈する。
## - 壊れた行・知らない type は警告を出して無視し、絶対に止まらない。
## - result を出さずに終了したら failure として扱う。
## - キャンセル時とゲーム終了時にはプロセスを kill する。

signal task_started(task_id: String, agent: String)
signal task_progress(task_id: String, pct: float, step: String)
signal task_said(task_id: String, text: String)
## status: "success" | "failure" | "cancelled"
signal task_finished(task_id: String, status: String, summary: String)
## 解釈済みの全イベント（デバッグ・将来の拡張用）。
signal task_event(task_id: String, event: Dictionary)
## Hub に既にあるタスクを引き継いだ（ゲームの再起動後など）。active=false は終わっているタスク。
signal task_adopted(task_id: String, meta: Dictionary, active: bool)
## Hub が実行の承認を求めている。承認ダイアログが受ける。
signal approval_requested(task_id: String, request: Dictionary)
## 承認待ちでなくなった（承認の送信、開始、終了）。
signal approval_resolved(task_id: String)

## 破棄された開発の委託が、結びついたタスクの取り消しを求めた（フェーズ2-6）。
signal commission_cancel_requested(task_id: String)

const AGENTS_PATH := "res://data/agents.json"
const BACKENDS := {
	"mock": preload("res://autoload/agent_backends/mock_backend.gd"),
	"process": preload("res://autoload/agent_backends/process_backend.gd"),
	"hub": preload("res://autoload/agent_backends/hub_backend.gd"),
}
## キャンセルを送ってから強制終了するまでの猶予。
const CANCEL_GRACE_SEC := 0.3

## true のとき全タスクを高速で動かす（テスト・デバッグ用。起動引数 --fast-agents でも有効）。
var fast_mode := false
## > 0 のとき各ステップの秒数を上書きする（テスト用）。
var step_seconds_override := -1.0
## 空でなければ全タスクのバックエンドをこれに置き換える（テスト用）。
var backend_override := ""

## 壊れた行を受け取った回数（テスト用）。
var bad_line_count := 0

var agents: Dictionary = {}
var _tasks: Dictionary = {}       # task_id -> Dictionary（状態）
var _backends: Dictionary = {}    # task_id -> backend（生きている間だけ）
var _pending_approvals: Dictionary = {}   # task_id -> approval_request（request_id, title, detail）
var _seq := 0
var _python_ok: Variant = null    # null=未確認


func _ready() -> void:
	if "--fast-agents" in OS.get_cmdline_user_args():
		fast_mode = true
	load_agents()
	HubClient.event_received.connect(_on_hub_event)
	HubClient.approval_requested.connect(_on_hub_approval)
	HubClient.snapshot_received.connect(apply_snapshot)
	HubClient.error_received.connect(_on_hub_error)


func load_agents(path: String = AGENTS_PATH) -> void:
	agents.clear()
	var text := FileAccess.get_file_as_string(path)
	var data: Variant = JSON.parse_string(text) if text != "" else null
	if not (data is Array):
		push_warning("[AgentBridge] %s を読めませんでした" % path)
		return
	for a in data:
		if a is Dictionary and a.has("id"):
			agents[str(a.id)] = a


# ---------------------------------------------------------------- 公開 API

## タスクを開始して task_id を返す。失敗したら ""。
## meta はタスク情報に添えるだけ（quest_id など）。
func start_task(agent_id: String, params: Dictionary = {}, meta: Dictionary = {}, options: Dictionary = {}) -> String:
	if not agents.has(agent_id):
		push_warning("[AgentBridge] 不明なエージェント: %s" % agent_id)
		return ""
	var cfg: Dictionary = agents[agent_id]
	var backend_kind := backend_override if backend_override != "" else str(cfg.get("backend", "mock"))
	if str(cfg.get("backend", "")) == "hub":
		backend_kind = "hub"   # Hub のクエストは他のバックエンドに置き換えない
	if backend_kind == "process" and not _python_available(cfg):
		push_warning("[AgentBridge] %s を実行できないため mock バックエンドで代用します" % cfg.get("command", "python3"))
		backend_kind = "mock"
	if not BACKENDS.has(backend_kind):
		push_warning("[AgentBridge] 不明なバックエンド: %s" % backend_kind)
		return ""

	_seq += 1
	# 再起動をまたいでも重ならないよう、乱数を混ぜる（Hub では task_id がタスクの一生の名前になる）
	var task_id := "t%d-%d-%04x" % [Time.get_unix_time_from_system(), _seq, randi() & 0xffff]
	var opts := options.duplicate()
	if fast_mode:
		opts["fast"] = true
	if step_seconds_override > 0.0 and not opts.has("step_seconds"):
		opts["step_seconds"] = step_seconds_override

	var backend: RefCounted = _new_task(task_id, agent_id, backend_kind, meta)
	if backend.start(task_id, cfg, params, opts) != OK:
		_tasks[task_id].status = "failure"
		_tasks[task_id].summary = "エージェントを起動できませんでした。"
		task_finished.emit.call_deferred(task_id, "failure", _tasks[task_id].summary)
		return task_id
	_tasks[task_id].pid = backend.get_pid()
	_backends[task_id] = backend
	return task_id


func _new_task(task_id: String, agent_id: String, backend_kind: String, meta: Dictionary) -> RefCounted:
	var backend: RefCounted = BACKENDS[backend_kind].new()
	backend.line_received.connect(_on_line.bind(task_id))
	backend.exited.connect(_on_exited.bind(task_id))
	_tasks[task_id] = {
		"id": task_id, "agent": agent_id, "backend": backend_kind, "status": "starting",
		"pct": 0.0, "step": "", "last_say": "", "summary": "", "meta": meta.duplicate(),
		"pid": -1,
	}
	return backend


## 作業中のエージェントにプレイヤーの発言を送る。送れたら true。
func interrupt(task_id: String, text: String) -> bool:
	text = text.strip_edges()
	if text.is_empty() or not is_running(task_id) or not _backends.has(task_id) or not _backends[task_id].can_send():
		return false
	_backends[task_id].send({"type": "interrupt", "task_id": task_id, "text": text})
	return true


## タスクを取り消す。cancel を送り、猶予後にプロセスを kill する。
func cancel(task_id: String) -> bool:
	if not is_running(task_id):
		return false
	var backend: RefCounted = _backends.get(task_id)
	# 先にキャンセル扱いにしておく（終了検知で failure にならないように）
	_finish_task(task_id, "cancelled", "キャンセルしました。")
	if backend != null:
		backend.send({"type": "cancel", "task_id": task_id})
		backend.stop(CANCEL_GRACE_SEC)
	return true


## 開発の委託の破棄から呼ばれる入口。結びついたタスクが動いていれば取り消す。
## 取り消しを求めたことを commission_cancel_requested で知らせる（Hub への cancel は Commission が送る）。
func cancel_commission(task_id: String) -> bool:
	commission_cancel_requested.emit(task_id)
	return cancel(task_id)


func is_running(task_id: String) -> bool:
	return _tasks.has(task_id) and _tasks[task_id].status in ["starting", "awaiting_approval", "running"]


func get_task(task_id: String) -> Dictionary:
	return _tasks.get(task_id, {}).duplicate()


## 外部プロセスの pid（無ければ -1）。
func get_task_pid(task_id: String) -> int:
	return int(_tasks.get(task_id, {}).get("pid", -1))


func has_live_backend(task_id: String) -> bool:
	return _backends.has(task_id) and _backends[task_id].is_alive()


## 全タスクを止めてプロセスを kill する（ゲーム終了・テストの後片付け）。
## Hub のタスクは止めない（Hub 側で作業は続き、次に接続したとき snapshot から戻る）。
func shutdown_all() -> void:
	for task_id in _backends.keys():
		var b: RefCounted = _backends[task_id]
		if _tasks.get(task_id, {}).get("backend") == "hub":
			b.kill()
			continue
		if is_running(task_id):
			_finish_task(task_id, "cancelled", "ゲームを終了しました。")
		if b.is_alive():
			b.kill()
	_backends.clear()


## ゲーム側の状態をすべて忘れる（ゲームの再起動の模擬・テスト用）。Hub のタスクには何もしない。
func forget_all() -> void:
	for b in _backends.values():
		b.kill()
	_backends.clear()
	_tasks.clear()
	for id in _pending_approvals.keys():
		approval_resolved.emit(id)
	_pending_approvals.clear()


func clear_finished() -> void:
	for task_id in _tasks.keys():
		if not is_running(task_id) and not _backends.has(task_id):
			_tasks.erase(task_id)


# ---------------------------------------------------------------- 内部

func _process(delta: float) -> void:
	for task_id in _backends.keys():
		var b: RefCounted = _backends.get(task_id)
		if b != null:
			b.poll(delta)
	for task_id in _backends.keys():
		var b2: RefCounted = _backends.get(task_id)
		if b2 != null and not b2.is_alive():
			_backends.erase(task_id)


func _notification(what: int) -> void:
	if what == NOTIFICATION_WM_CLOSE_REQUEST:
		shutdown_all()


func _exit_tree() -> void:
	shutdown_all()


## プロトコルの1行を解釈する（どのバックエンドの出力もここを通る）。
func _on_line(line: String, task_id: String) -> void:
	var ev := parse_line(line)
	if ev.is_empty():
		bad_line_count += 1
		return
	handle_event(task_id, ev)


## 1行を辞書にする。壊れていたら警告を出して {} を返す（例外は出さない）。
func parse_line(line: String) -> Dictionary:
	line = line.strip_edges()
	if line.is_empty():
		return {}
	var json := JSON.new()
	if json.parse(line) != OK:
		_log_warn("壊れた行を無視しました: %s" % line.left(200))
		return {}
	if not (json.data is Dictionary):
		_log_warn("オブジェクトでない行を無視しました: %s" % line.left(200))
		return {}
	var ev: Dictionary = json.data
	if not (ev.get("type") is String):
		_log_warn("type の無い行を無視しました: %s" % line.left(200))
		return {}
	return ev


## 解釈済みイベントを処理する。知らない type は無視する。
func handle_event(task_id: String, ev: Dictionary) -> void:
	if not _tasks.has(task_id):
		return
	var t: Dictionary = _tasks[task_id]
	if ev.has("task_id") and str(ev.task_id) != task_id:
		_log_warn("別タスク(%s)のイベントを無視しました" % str(ev.task_id))
		return
	if not is_running(task_id):
		# 終わったタスクの残りの出力は捨てる。ただし Hub の result は ack する（消さないと再接続のたびに届く）
		if str(ev.type) == "result" and t.backend == "hub":
			HubClient.ack(task_id)
		return
	match str(ev.type):
		"started":
			_resolve_approval(task_id)
			t.status = "running"
			task_started.emit(task_id, str(ev.get("agent", t.agent)))
		"progress":
			var pct_v: Variant = ev.get("pct")
			if not (pct_v is float or pct_v is int):
				_log_warn("progress の pct が数値ではありません: %s" % str(pct_v))
				return
			t.status = "running"
			t.pct = clampf(float(pct_v), 0.0, 100.0)
			t.step = str(ev.get("step", t.step))
			task_progress.emit(task_id, t.pct, t.step)
		"say":
			var text := str(ev.get("text", "")).strip_edges()
			if text.is_empty():
				return
			t.last_say = text
			task_said.emit(task_id, text)
		"result":
			var status := str(ev.get("status", "failure"))
			if status != "success" and status != "cancelled":
				status = "failure"
			if status == "success":
				t.pct = 100.0
			_finish_task(task_id, status, str(ev.get("summary", "")))
			# 報酬の付与は task_finished の受け手が済ませている。そのあとで ack する（Hub は ack まで result を保持する）
			if t.backend == "hub":
				HubClient.ack(task_id)
			return
		_:
			print_verbose("[AgentBridge] 知らない type を無視: %s" % str(ev.type))
			return
	task_event.emit(task_id, ev)


func _on_exited(exit_code: int, task_id: String) -> void:
	if is_running(task_id):
		_finish_task(task_id, "failure", "エージェントが結果を返さずに終了しました（終了コード %d）。" % exit_code)


func _finish_task(task_id: String, status: String, summary: String) -> void:
	var t: Dictionary = _tasks[task_id]
	_resolve_approval(task_id)
	t.status = status
	t.summary = summary
	task_event.emit(task_id, {"type": "result", "status": status, "summary": summary})
	task_finished.emit(task_id, status, summary)


# ---------------------------------------------------------------- Hub

## HubClient から来た started / progress / say / result を、そのタスクのバックエンド経由で
## 「1行1JSON」として流す（他のバックエンドと同じ解釈経路を通す）。
func _on_hub_event(msg: Dictionary) -> void:
	var id := str(msg.get("task_id", ""))
	if id == "" or not _tasks.has(id):
		return
	if _backends.has(id):
		_backends[id].deliver(msg)
	elif str(msg.get("type")) == "result" and _tasks[id].backend == "hub":
		HubClient.ack(id)   # 既に終わっている（取り消し済みなど）。ack だけ返す


func _on_hub_approval(msg: Dictionary) -> void:
	var id := str(msg.get("task_id", ""))
	if is_running(id) and _tasks[id].backend == "hub":
		_set_pending_approval(id, msg)


func _on_hub_error(msg: Dictionary) -> void:
	# submit が受け付けられなかったときだけタスクを失敗にする（interrupt などの error はトーストだけ）
	var id := str(msg.get("task_id", ""))
	if _tasks.has(id) and _tasks[id].backend == "hub" and _tasks[id].status == "starting":
		if _backends.has(id):
			_backends[id].kill()
		_finish_task(id, "failure", "Hub が依頼を受け付けませんでした: %s" % str(msg.get("message", "")))


func _set_pending_approval(task_id: String, req: Dictionary) -> void:
	_tasks[task_id].status = "awaiting_approval"
	var known: Dictionary = _pending_approvals.get(task_id, {})
	_pending_approvals[task_id] = req
	if str(known.get("request_id", "")) != str(req.get("request_id", "")):
		approval_requested.emit(task_id, req)
		task_event.emit(task_id, {"type": "approval_request"})


func _resolve_approval(task_id: String) -> void:
	if _pending_approvals.has(task_id):
		_pending_approvals.erase(task_id)
		approval_resolved.emit(task_id)


func get_pending_approvals() -> Dictionary:
	return _pending_approvals.duplicate(true)


func is_awaiting_approval(task_id: String) -> bool:
	return _tasks.get(task_id, {}).get("status", "") == "awaiting_approval"


## 承認ダイアログの答えを Hub に送る。送れたら true（送れなければ承認待ちのまま）。
func respond_approval(task_id: String, request_id: String, allow: bool) -> bool:
	if not _pending_approvals.has(task_id):
		return false
	var err := HubClient.send_json({"type": "approve", "task_id": task_id, "request_id": request_id,
			"decision": "allow" if allow else "deny"})
	if err != OK:
		return false
	_pending_approvals.erase(task_id)
	approval_resolved.emit(task_id)
	return true


## Hub の snapshot（正）に合わせて、ゲーム側のタスクの状態を戻す。
## - 知らないタスクは引き継ぐ（ゲームを再起動した後）。
## - 終わっていて ack されていないタスクは result として流し（報酬の付与は受け手）、そのあと ack する。
## - Hub が知らない実行中のタスクは失敗にする。
func apply_snapshot(tasks: Array) -> void:
	var seen := {}
	for t in tasks:
		if not (t is Dictionary):
			continue
		var id := str(t.get("task_id", ""))
		if id == "":
			continue
		if str(t.get("heroine", "")) != "":
			continue   # v3 の委託は Commission が扱う
		seen[id] = true
		var status := str(t.get("status", ""))
		var finished := status in ["success", "failure", "cancelled"]
		if not _tasks.has(id):
			_adopt(t, not finished)
		if not is_running(id):
			# ゲーム側では終わっている。Hub が終わっていれば ack、まだ動いていれば取り消しを再送する
			if finished:
				HubClient.ack(id)
			elif _tasks[id].backend == "hub":
				HubClient.send_json({"type": "cancel", "task_id": id})
			continue
		var b: RefCounted = _backends.get(id)
		if b == null:
			continue
		var local: Dictionary = _tasks[id]
		match status:
			"awaiting_approval":
				var pa: Variant = t.get("pending_approval")
				if pa is Dictionary:
					_set_pending_approval(id, pa)
				else:
					local.status = "awaiting_approval"
			"running":
				if local.status != "running":
					b.deliver({"type": "started", "agent": str(t.get("agent", ""))})
				b.deliver({"type": "progress", "pct": float(t.get("pct", 0)), "step": str(t.get("step", ""))})
				var say := str(t.get("last_say", ""))
				if say != "" and say != local.last_say:
					b.deliver({"type": "say", "text": say})
			"success", "failure", "cancelled":
				b.deliver({"type": "result", "status": status, "summary": str(t.get("summary", ""))})
	for id in _tasks.keys():
		if _tasks[id].backend == "hub" and is_running(id) and not seen.has(id):
			if _backends.has(id):
				_backends[id].kill()
			_finish_task(id, "failure", "Hub にこの依頼が残っていませんでした。")


## Hub にあってゲームが知らないタスクを引き継ぐ。
func _adopt(t: Dictionary, active: bool) -> void:
	var id := str(t.get("task_id", ""))
	var agent := str(t.get("agent", "hub"))
	var meta := {"quest_id": "hub:" + str(t.get("quest_id", "")), "adopted": true}
	var backend: RefCounted = _new_task(id, agent, "hub", meta)
	backend.adopt(id, agent)
	_backends[id] = backend
	_tasks[id].agent = "hub"
	task_adopted.emit(id, meta, active)


## エージェント由来の想定内の異常（壊れた行など）はログに出すだけにする。
func _log_warn(msg: String) -> void:
	print("[AgentBridge] 警告: ", msg)


func _python_available(cfg: Dictionary) -> bool:
	var cmd := str(cfg.get("command", "python3"))
	if cmd != "python3":
		return true
	if _python_ok == null:
		var out := []
		_python_ok = OS.execute(cmd, ["--version"], out, true) == 0
	return bool(_python_ok)
