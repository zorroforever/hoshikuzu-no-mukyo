extends Node
## プロジェクト内の全 .gd / .tscn を読み込み、パースエラーがあれば非0で終了する。
## （--import はシーンから参照されないスクリプトを解析しないため、ここで全部読む）

func _ready() -> void:
	var failures: Array[String] = []
	var files: Array[String] = []
	_collect("res://", files)
	for f in files:
		var res := ResourceLoader.load(f, "", ResourceLoader.CACHE_MODE_REUSE)
		if res == null:
			failures.append(f)
		elif res is GDScript and not (res as GDScript).can_instantiate():
			failures.append(f)
	print("[load_all] %d files checked, %d failed" % [files.size(), failures.size()])
	for f in failures:
		print("[load_all] FAILED: ", f)
	get_tree().quit(1 if not failures.is_empty() else 0)


func _collect(dir: String, out: Array[String]) -> void:
	var d := DirAccess.open(dir)
	if d == null:
		return
	for sub in d.get_directories():
		if sub.begins_with("."):
			continue
		_collect(dir.path_join(sub), out)
	for f in d.get_files():
		if f.ends_with(".gd") or f.ends_with(".tscn"):
			out.append(dir.path_join(f))
