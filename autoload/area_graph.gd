extends RefCounted
## エリアグラフ（data/area_graph.json）。エリアをノード、出口を辺とする無向グラフ。
## 辺には、両端の出口ノード名と到着スポーン、画面外で移動にかかる秒数を持たせる。
##   a_exit   エリア a にある、b へ出る出口のノード名
##   a_arrive b から来た人が a で現れるスポーン id（プレイヤーが同じ出口から来たときの出現位置と同じ）
## 経路は所要秒数の最短経路（ダイクストラ法）。

const DEFAULT_PATH := "res://data/area_graph.json"

var areas: Dictionary = {}    # area_id -> { name, wander: [[minx, minz, maxx, maxz], ...] }
var edges: Array[Dictionary] = []
var _adj: Dictionary = {}     # area_id -> { neighbor_id: edge }


static func load_file(path := DEFAULT_PATH) -> RefCounted:
	var g: RefCounted = (load("res://autoload/area_graph.gd") as GDScript).new()
	var data: Variant = JSON.parse_string(FileAccess.get_file_as_string(path))
	if data is Dictionary:
		g.parse(data)
	else:
		push_warning("[AreaGraph] 読み込めません: %s" % path)
	return g


func parse(data: Dictionary) -> void:
	areas = {}
	edges = []
	_adj = {}
	var a: Variant = data.get("areas", {})
	if a is Dictionary:
		for id in a:
			var info: Dictionary = (a[id] as Dictionary).duplicate(true) if a[id] is Dictionary else {}
			areas[str(id)] = info
			_adj[str(id)] = {}
	var es: Variant = data.get("edges", [])
	if es is Array:
		for e in es:
			if not (e is Dictionary):
				continue
			var ea := str(e.get("a", ""))
			var eb := str(e.get("b", ""))
			if not areas.has(ea) or not areas.has(eb) or ea == eb:
				push_warning("[AreaGraph] 不正な辺: %s - %s" % [ea, eb])
				continue
			var edge := {
				"a": ea, "b": eb, "seconds": maxf(float(e.get("seconds", 10.0)), 0.1),
				"a_exit": str(e.get("a_exit", "")), "a_arrive": str(e.get("a_arrive", "")),
				"b_exit": str(e.get("b_exit", "")), "b_arrive": str(e.get("b_arrive", "")),
			}
			edges.append(edge)
			_adj[ea][eb] = edge
			_adj[eb][ea] = edge


func has_area(id: String) -> bool:
	return areas.has(id)


func area_ids() -> Array:
	return areas.keys()


func area_name(id: String) -> String:
	return str((areas.get(id, {}) as Dictionary).get("name", id))


func neighbors(id: String) -> Array:
	return (_adj.get(id, {}) as Dictionary).keys()


func has_edge(a: String, b: String) -> bool:
	return (_adj.get(a, {}) as Dictionary).has(b)


## a と b をつなぐ辺（無ければ空）。
func edge_between(a: String, b: String) -> Dictionary:
	return (_adj.get(a, {}) as Dictionary).get(b, {})


## 辺の所要秒数（辺が無ければ -1）。
func seconds(a: String, b: String) -> float:
	var e := edge_between(a, b)
	return float(e.seconds) if not e.is_empty() else -1.0


## エリア from にある、to へ出る出口のノード名。
func exit_of(from: String, to: String) -> String:
	var e := edge_between(from, to)
	if e.is_empty():
		return ""
	return str(e.a_exit) if str(e.a) == from else str(e.b_exit)


## from から来た人が、エリア to で現れるスポーン id。
func arrive_spawn(from: String, to: String) -> String:
	var e := edge_between(from, to)
	if e.is_empty():
		return ""
	return str(e.a_arrive) if str(e.a) == to else str(e.b_arrive)


func wander_rects(id: String) -> Array:
	var w: Variant = (areas.get(id, {}) as Dictionary).get("wander", [])
	return w if w is Array else []


## 最短経路（始点と終点を含むエリア id の配列）。つながっていなければ空。
func shortest_path(from: String, to: String) -> Array[String]:
	var out: Array[String] = []
	if not areas.has(from) or not areas.has(to):
		return out
	if from == to:
		out.append(from)
		return out
	var dist := {from: 0.0}
	var prev := {}
	var todo: Array[String] = [from]
	var done := {}
	while not todo.is_empty():
		var best := 0
		for i in todo.size():
			if float(dist[todo[i]]) < float(dist[todo[best]]):
				best = i
		var cur: String = todo[best]
		todo.remove_at(best)
		if done.has(cur):
			continue
		done[cur] = true
		if cur == to:
			break
		for nb in (_adj[cur] as Dictionary):
			var nd: float = float(dist[cur]) + float((_adj[cur][nb] as Dictionary).seconds)
			if not dist.has(nb) or nd < float(dist[nb]) - 0.0001:
				dist[nb] = nd
				prev[nb] = cur
				todo.append(nb)
	if not done.has(to):
		return out
	var p: String = to
	out.append(p)
	while p != from:
		p = prev[p]
		out.push_front(p)
	return out


## 経路の合計秒数。
func path_seconds(path: Array) -> float:
	var s := 0.0
	for i in range(path.size() - 1):
		s += seconds(str(path[i]), str(path[i + 1]))
	return s
