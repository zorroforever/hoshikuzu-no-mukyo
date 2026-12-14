extends Node
## ゲームとエージェントの橋渡し。プロトコルは docs/agent-protocol.md。
##
## - バックエンドは data/agents.json の backend で選ぶ（"mock" | "process"）。
##   BACKENDS に足せば差し替えられる（フェーズ2の WebSocket / Agent Hub もここ）。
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

const AGENTS_PATH := "res://data/agents.json"
const BACKENDS := {
	"mock": preload("res://autoload/agent_backends/mock_backend.gd"),
	"process": preload("res://autoload/agent_backends/process_backend.gd"),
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
var _seq := 0
var _python_ok: Variant = null    # null=未確認


func _ready() -> void:
	if "--fast-agents" in OS.get_cmdline_user_args():
		fast_mode = true
	load_agents()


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
	if backend_kind == "process" and not _python_available(cfg):
		push_warning("[AgentBridge] %s を実行できないため mock バックエンドで代用します" % cfg.get("command", "python3"))
		backend_kind = "mock"
	if not BACKENDS.has(backend_kind):
		push_warning("[AgentBridge] 不明なバックエンド: %s" % backend_kind)
		return ""

	_seq += 1
	var task_id := "t%d-%d" % [Time.get_unix_time_from_system(), _seq]
	var opts := options.duplicate()
	if fast_mode:
		opts["fast"] = true
	if step_seconds_override > 0.0 and not opts.has("step_seconds"):
		opts["step_seconds"] = step_seconds_override

	var backend: RefCounted = BACKENDS[backend_kind].new()
	backend.line_received.connect(_on_line.bind(task_id))
	backend.exited.connect(_on_exited.bind(task_id))
	_tasks[task_id] = {
		"id": task_id, "agent": agent_id, "backend": backend_kind, "status": "starting",
		"pct": 0.0, "step": "", "last_say": "", "summary": "", "meta": meta.duplicate(),
		"pid": -1,
	}
	if backend.start(task_id, cfg, params, opts) != OK:
		_tasks[task_id].status = "failure"
		_tasks[task_id].summary = "エージェントを起動できませんでした。"
		task_finished.emit.call_deferred(task_id, "failure", _tasks[task_id].summary)
		return task_id
	_tasks[task_id].pid = backend.get_pid()
	_backends[task_id] = backend
	return task_id


## 作業中のエージェントにプレイヤーの発言を送る。送れたら true。
func interrupt(task_id: String, text: String) -> bool:
	text = text.strip_edges()
	if text.is_empty() or not is_running(task_id):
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


func is_running(task_id: String) -> bool:
	return _tasks.has(task_id) and _tasks[task_id].status in ["starting", "running"]


func get_task(task_id: String) -> Dictionary:
	return _tasks.get(task_id, {}).duplicate()


## 外部プロセスの pid（無ければ -1）。
func get_task_pid(task_id: String) -> int:
	return int(_tasks.get(task_id, {}).get("pid", -1))


func has_live_backend(task_id: String) -> bool:
	return _backends.has(task_id) and _backends[task_id].is_alive()


## 全タスクを止めてプロセスを kill する（ゲーム終了・テストの後片付け）。
func shutdown_all() -> void:
	for task_id in _backends.keys():
		var b: RefCounted = _backends[task_id]
		if is_running(task_id):
			_finish_task(task_id, "cancelled", "ゲームを終了しました。")
		if b.is_alive():
			b.kill()
	_backends.clear()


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
		return  # 終わったタスクの残りの出力は捨てる
	match str(ev.type):
		"started":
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
			if status != "success":
				status = "failure"
			if status == "success":
				t.pct = 100.0
			_finish_task(task_id, status, str(ev.get("summary", "")))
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
	t.status = status
	t.summary = summary
	task_event.emit(task_id, {"type": "result", "status": status, "summary": summary})
	task_finished.emit(task_id, status, summary)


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
