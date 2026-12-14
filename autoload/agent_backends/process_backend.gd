extends "res://autoload/agent_backends/agent_backend.gd"
## 外部プロセスを stdio パイプ付きで起動するバックエンド。
##
## Godot 4.8 での実測にもとづく実装メモ:
## - OS.execute_with_pipe(path, args, false) は {stdio, stderr, pid} を返す。
##   blocking=false にすると get_buffer() はデータが無ければ即座に空で戻る（固まらない）。
## - 存在しないコマンドでも pid は返り、すぐ終了する（終了コードは環境依存）。
## - 子が終了したあとに書き込んでもクラッシュしない（get_error() が ERR_FILE_CANT_WRITE）。
## - OS.kill() は子を回収（reap）するので、その後 is_process_running() を呼ぶと
##   エラーが出力される。kill 後は pid を問い合わせない。

const READ_CHUNK := 65536
const MAX_READS_PER_POLL := 16

var _pid := -1
var _stdio: FileAccess = null
var _stderr: FileAccess = null
var _out_buf := PackedByteArray()
var _err_buf := PackedByteArray()
var _alive := false
var _kill_at_msec := -1
var exit_code := -1


func backend_name() -> String:
	return "process"


func start(p_task_id: String, agent_cfg: Dictionary, params: Dictionary, options: Dictionary) -> Error:
	task_id = p_task_id
	agent_id = str(agent_cfg.get("id", ""))
	var command := str(agent_cfg.get("command", "python3"))
	var args := PackedStringArray()
	for a in agent_cfg.get("args", []):
		args.append(_resolve_arg(str(a)))
	# params の JSON は base64 で渡す（Windows では引数中の " が失われ、JSON が壊れるため）
	var params_b64 := Marshalls.utf8_to_base64(JSON.stringify(params))
	args.append_array(["--task-id", task_id, "--agent", agent_id, "--params-b64", params_b64])
	if options.get("fast", false):
		args.append("--fast")
	var step_seconds := float(options.get("step_seconds", -1.0))
	if step_seconds > 0.0:
		args.append_array(["--step-seconds", str(step_seconds)])
	for a in options.get("extra_args", []):
		args.append(str(a))
	var d := OS.execute_with_pipe(command, args, false)
	if d.is_empty() or int(d.get("pid", -1)) <= 0:
		push_warning("[ProcessBackend] 起動に失敗しました: %s %s" % [command, " ".join(args)])
		return ERR_CANT_CREATE
	_pid = int(d.pid)
	_stdio = d.stdio
	_stderr = d.stderr
	_alive = true
	return OK


## "res://..." で始まる引数は実パスに直す。
static func _resolve_arg(a: String) -> String:
	if a.begins_with("res://") or a.begins_with("user://"):
		return ProjectSettings.globalize_path(a)
	return a


func send(msg: Dictionary) -> void:
	if not _alive or _stdio == null:
		return
	_stdio.store_string(JSON.stringify(msg) + "\n")
	_stdio.flush()


func poll(_delta: float) -> void:
	if _stdio == null:
		return
	_drain()
	if not _alive:
		return
	if _kill_at_msec >= 0 and Time.get_ticks_msec() >= _kill_at_msec:
		kill()
		return
	if not OS.is_process_running(_pid):
		_drain()
		_flush_partial()
		exit_code = OS.get_process_exit_code(_pid)
		_finish(exit_code)


func stop(grace_sec: float) -> void:
	if not _alive:
		return
	if grace_sec <= 0.0:
		kill()
	else:
		_kill_at_msec = Time.get_ticks_msec() + int(grace_sec * 1000.0)


func kill() -> void:
	if not _alive:
		return
	OS.kill(_pid)
	# OS.kill は子を回収するので、以後 pid を問い合わせない。
	_drain()
	_flush_partial()
	_finish(-1)


func is_alive() -> bool:
	return _alive


func get_pid() -> int:
	return _pid


func _finish(code: int) -> void:
	_alive = false
	_kill_at_msec = -1
	_stdio = null
	_stderr = null
	exited.emit(code)


func _drain() -> void:
	# PackedByteArray の値渡し／参照渡しに依存しないよう、メンバーを直接更新する。
	if _stdio != null:
		_out_buf.append_array(_read_all(_stdio))
		while true:
			var nl := _out_buf.find(10)
			if nl < 0:
				break
			var line := _out_buf.slice(0, nl).get_string_from_utf8()
			_out_buf = _out_buf.slice(nl + 1)
			_emit_line(line, true)
	if _stderr != null:
		_err_buf.append_array(_read_all(_stderr))
		while true:
			var enl := _err_buf.find(10)
			if enl < 0:
				break
			var eline := _err_buf.slice(0, enl).get_string_from_utf8()
			_err_buf = _err_buf.slice(enl + 1)
			_emit_line(eline, false)


static func _read_all(f: FileAccess) -> PackedByteArray:
	var out := PackedByteArray()
	for i in MAX_READS_PER_POLL:
		var chunk := f.get_buffer(READ_CHUNK)
		if chunk.is_empty():
			break
		out.append_array(chunk)
	return out


func _flush_partial() -> void:
	if not _out_buf.is_empty():
		var line := _out_buf.get_string_from_utf8()
		_out_buf = PackedByteArray()
		_emit_line(line, true)
	if not _err_buf.is_empty():
		var eline := _err_buf.get_string_from_utf8()
		_err_buf = PackedByteArray()
		_emit_line(eline, false)


func _emit_line(line: String, is_stdout: bool) -> void:
	line = line.strip_edges()
	if line.is_empty():
		return
	if is_stdout:
		line_received.emit(line)
	else:
		print("[agent %s stderr] %s" % [task_id, line])
