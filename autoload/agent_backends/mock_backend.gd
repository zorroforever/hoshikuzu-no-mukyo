extends "res://autoload/agent_backends/agent_backend.gd"
## エンジン内のタイマー駆動のモック。tools/mock_agent.py と同じイベントを同じ「行」で出す。
## 単体テスト用、および python3 が無い環境でのフォールバック。

const DEFAULT_STEPS := [
	{"name": "リポジトリを読む", "say": "まずはリポジトリを読んでみるね。どこに何があるかな…"},
	{"name": "計画を立てる", "say": "よし、手順が見えてきた。計画を立てよう。"},
	{"name": "実装", "say": "カタカタ…いま実装してるところ！"},
	{"name": "テスト", "say": "テストを回してみる。緑になりますように…"},
]

var _steps: Array = []
var _title := "おしごと"
var _step_seconds := 3.5
var _tick := 0.5
var _fail := false
var _alive := false
var _started := false
var _step_index := 0
var _step_time := 0.0
var _since_tick := 0.0
var _inbox: Array[Dictionary] = []
var _cancelled := false


func backend_name() -> String:
	return "mock"


func start(p_task_id: String, agent_cfg: Dictionary, params: Dictionary, options: Dictionary) -> Error:
	task_id = p_task_id
	agent_id = str(agent_cfg.get("id", "mock"))
	_title = str(params.get("title", _title))
	_steps = []
	var steps: Variant = params.get("steps", [])
	if steps is Array:
		for s in steps:
			if s is Dictionary and str(s.get("name", "")) != "":
				_steps.append({"name": str(s.name), "say": str(s.get("say", ""))})
			elif s is String and s != "":
				_steps.append({"name": s, "say": ""})
	if _steps.is_empty():
		_steps = DEFAULT_STEPS.duplicate(true)
	var override := float(options.get("step_seconds", -1.0))
	if override > 0.0:
		_step_seconds = override
	elif options.get("fast", false):
		_step_seconds = 0.1
	else:
		_step_seconds = float(params.get("step_seconds", 3.5))
	_tick = clampf(_step_seconds / 5.0, 0.02, 0.5)
	_fail = bool(params.get("fail", false)) or ("--fail" in options.get("extra_args", []))
	_alive = true
	return OK


func send(msg: Dictionary) -> void:
	if _alive:
		_inbox.append(msg)


func poll(delta: float) -> void:
	if not _alive:
		return
	if not _started:
		_started = true
		_emit({"type": "started", "agent": agent_id})
		_begin_step()
	_handle_inbox()
	if _cancelled:
		_finish(0)
		return
	_step_time += delta
	_since_tick += delta
	var frac := minf(1.0, _step_time / _step_seconds)
	if _since_tick >= _tick or frac >= 1.0:
		_since_tick = 0.0
		var pct := int(round((_step_index + frac) / float(_steps.size()) * 100.0))
		_emit({"type": "progress", "pct": mini(pct, 99), "step": _current_step()})
	if frac >= 1.0:
		_step_index += 1
		if _step_index >= _steps.size():
			_emit({"type": "progress", "pct": 100, "step": "完了"})
			if _fail:
				_emit({"type": "result", "status": "failure", "summary": "「%s」はうまくいかなかった…" % _title})
			else:
				_emit({"type": "result", "status": "success", "summary": "「%s」が終わったよ！" % _title})
			_finish(0)
		else:
			_begin_step()


func kill() -> void:
	if _alive:
		_finish(-1)


func is_alive() -> bool:
	return _alive


func _begin_step() -> void:
	_step_time = 0.0
	var say := str(_steps[_step_index].get("say", ""))
	if say != "":
		_emit({"type": "say", "text": say})


func _current_step() -> String:
	if _step_index < _steps.size():
		return str(_steps[_step_index].name)
	return "準備"


func _handle_inbox() -> void:
	while not _inbox.is_empty():
		var msg: Dictionary = _inbox.pop_front()
		match str(msg.get("type", "")):
			"interrupt":
				var text := str(msg.get("text", "")).strip_edges()
				if text != "":
					_emit({"type": "say", "text": "「%s」だね、了解！いまは『%s』の途中だから、そこに反映するよ。" % [text, _current_step()]})
			"cancel":
				_cancelled = true


func _emit(ev: Dictionary) -> void:
	ev["task_id"] = task_id
	line_received.emit(JSON.stringify(ev))


func _finish(code: int) -> void:
	_alive = false
	exited.emit(code)
