extends RefCounted
## ヘッドレステストの基底クラス。test_ で始まるメソッドが1件のテストになる（await してよい）。

var runner: Node
var failed := false


func before_each() -> void:
	pass


func after_each() -> void:
	pass


func tree() -> SceneTree:
	return runner.get_tree()


func check(cond: bool, msg: String) -> bool:
	if not cond:
		failed = true
		runner.report_failure(msg)
	return cond


func check_eq(actual: Variant, expected: Variant, msg: String) -> bool:
	return check(actual == expected, "%s（期待: %s / 実際: %s）" % [msg, str(expected), str(actual)])


func frames(n := 1) -> void:
	for i in n:
		await tree().process_frame


func physics_frames(n := 1) -> void:
	for i in n:
		await tree().physics_frame


func seconds(s: float) -> void:
	await tree().create_timer(s).timeout


## cond が true になるまで毎フレーム待つ。timeout 秒で失敗にする。
func wait_until(cond: Callable, timeout_sec: float, msg: String) -> bool:
	var deadline := Time.get_ticks_msec() + int(timeout_sec * 1000.0)
	while Time.get_ticks_msec() < deadline:
		if cond.call():
			return true
		await tree().process_frame
	return check(cond.call(), "タイムアウト(%.1fs): %s" % [timeout_sec, msg])


## プロセスが生きているか（OS.kill 後に is_process_running を呼ぶとエラーが出るので /proc で見る）。
static func pid_alive(pid: int) -> bool:
	if pid <= 0:
		return false
	if OS.get_name() == "Windows":
		var out := []
		OS.execute("tasklist", ["/FI", "PID eq %d" % pid, "/NH", "/FO", "CSV"], out, true)
		return "\"%d\"" % pid in "".join(out)
	if DirAccess.dir_exists_absolute("/proc/%d" % pid):
		# ゾンビは終了扱い
		var status := FileAccess.get_file_as_string("/proc/%d/status" % pid)
		return not ("State:\tZ" in status)
	return false


static func read_save(path: String) -> Dictionary:
	if not FileAccess.file_exists(path):
		return {}
	var d: Variant = JSON.parse_string(FileAccess.get_file_as_string(path))
	return d if d is Dictionary else {}
