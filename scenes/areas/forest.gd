extends "res://scenes/areas/area_base.gd"
## 森。町の東。町（西）と池（北）への出口があり、東寄りに Pi の畑（作業場）がある。
## 木は通路（出口どうしをつなぐ道と畑への道）を避けて、乱数の種を固定して並べる。

## 木を植えない矩形 [minx, minz, maxx, maxz]（通路と畑まわり）。
const CLEAR_RECTS := [
	[-19.0, -3.2, 2.5, 3.2],     # 町の出口から東へ
	[-2.5, -14.0, 2.5, 0.0],     # 池の出口から南へ
	[2.5, -3.7, 17.0, 1.7],      # 東の小道
	[1.0, 1.0, 5.5, 10.5],       # 畑への道
	[4.5, 2.5, 15.5, 10.5],      # 畑
]

const FIELD_MIN := Vector2(5.0, 3.0)
const FIELD_MAX := Vector2(15.0, 10.0)


func _init() -> void:
	area_id = "forest"


func _build() -> void:
	add_ground(Vector2(40, 30), Vector3.ZERO, Color(0.36, 0.58, 0.32))
	# 見えない外周
	add_invisible_wall(Vector3(0.2, 4, 30), Vector3(-20.2, 2, 0))
	add_invisible_wall(Vector3(0.2, 4, 30), Vector3(19.8, 2, 0))
	add_invisible_wall(Vector3(40, 4, 0.2), Vector3(0, 2, -15.0))
	add_invisible_wall(Vector3(40, 4, 0.2), Vector3(0, 2, 14.8))

	# 小道
	var path := Color(0.78, 0.68, 0.5)
	add_visual_box(Vector3(21.0, 0.02, 2.2), Vector3(-8.5, 0.01, 0.0), path)
	add_visual_box(Vector3(2.2, 0.02, 14.0), Vector3(0.0, 0.01, -7.0), path)
	add_visual_box(Vector3(14.0, 0.02, 2.2), Vector3(9.0, 0.01, -1.0), path)
	add_visual_box(Vector3(2.0, 0.02, 7.0), Vector3(3.6, 0.011, 4.0), path)

	_scatter_trees()
	_build_field()

	# 出口とスポーン
	add_label("← 町へ", Vector3(-17.0, 2.2, 0.0), 56)
	add_exit("TownExit", Vector3(1.2, 2.0, 4.0), Vector3(-19.0, 1.0, 0.0), "town", "from_forest")
	add_label("池へ ↑", Vector3(0.0, 2.2, -12.0), 56)
	add_exit("PondExit", Vector3(4.0, 2.0, 1.2), Vector3(0.0, 1.0, -13.8), "pond", "from_forest")
	add_spawn("from_town", Vector3(-16.8, 0.05, 0.0), -90.0)
	add_spawn("from_pond", Vector3(0.0, 0.05, -11.6), 180.0)


func _scatter_trees() -> void:
	var rng := RandomNumberGenerator.new()
	rng.seed = 20261215
	var placed := 0
	var tries := 0
	var spots: Array[Vector3] = []
	while placed < 46 and tries < 600:
		tries += 1
		var p := Vector3(rng.randf_range(-18.6, 18.6), 0, rng.randf_range(-13.4, 13.4))
		if in_rects(p, CLEAR_RECTS, 1.3):
			continue
		var ok := true
		for q in spots:
			if q.distance_to(p) < 2.6:
				ok = false
				break
		if not ok:
			continue
		spots.append(p)
		add_tree(p, rng.randf_range(0.9, 1.5))
		placed += 1
	# 切り株と花
	for i in 6:
		var p := Vector3(rng.randf_range(-17, 17), 0, rng.randf_range(-12, 12))
		if not in_rects(p, CLEAR_RECTS, 0.5):
			add_cylinder_body(0.35, 0.4, p + Vector3(0, 0.2, 0), Color(0.52, 0.38, 0.26))
	var cols := [Color(1, 0.75, 0.85), Color(1, 0.95, 0.5), Color(0.8, 0.7, 1.0)]
	for i in 30:
		var p := Vector3(rng.randf_range(-18, 18), 0, rng.randf_range(-13, 13))
		if not in_rects(p, [[-19.0, -1.2, 18.0, 1.2], [-1.2, -14.0, 1.2, 0.0]], 0.0):
			add_flower(p, cols[i % cols.size()])


## Pi の畑：土の畝、作物、柵（西側の中ほどが入口）、かかし、立て札、道具箱。
func _build_field() -> void:
	var soil := Color(0.45, 0.31, 0.2)
	var crop := Color(0.35, 0.78, 0.4)
	for r in 4:
		var z := 4.2 + r * 1.6
		add_visual_box(Vector3(7.6, 0.18, 0.9), Vector3(10.6, 0.09, z), soil)
		for k in 7:
			var x := 7.4 + k * 1.05
			add_mesh(ChibiBuilder.sphere(0.2), Vector3(x, 0.3, z), crop, Vector3.ZERO, Vector3(1, 1.25, 1))
			if (r + k) % 3 == 0:
				add_mesh(ChibiBuilder.sphere(0.09), Vector3(x + 0.12, 0.5, z + 0.05), Color(0.95, 0.4, 0.3))
	# 柵（西の辺の z 5〜8 を空ける）
	var fence := Color(0.7, 0.55, 0.38)
	var x0 := FIELD_MIN.x
	var x1 := FIELD_MAX.x
	var z0 := FIELD_MIN.y
	var z1 := FIELD_MAX.y
	add_box(Vector3(x1 - x0, 0.9, 0.15), Vector3((x0 + x1) / 2, 0.45, z0), fence)
	add_box(Vector3(x1 - x0, 0.9, 0.15), Vector3((x0 + x1) / 2, 0.45, z1), fence)
	add_box(Vector3(0.15, 0.9, z1 - z0), Vector3(x1, 0.45, (z0 + z1) / 2), fence)
	add_box(Vector3(0.15, 0.9, 2.0), Vector3(x0, 0.45, 4.0), fence)
	add_box(Vector3(0.15, 0.9, 2.0), Vector3(x0, 0.45, 9.0), fence)
	# かかし
	var sc := Vector3(13.6, 0, 7.0)
	add_box(Vector3(0.12, 1.7, 0.12), sc + Vector3(0, 0.85, 0), Color(0.5, 0.36, 0.22))
	add_visual_box(Vector3(1.3, 0.1, 0.1), sc + Vector3(0, 1.3, 0), Color(0.5, 0.36, 0.22))
	add_mesh(ChibiBuilder.sphere(0.24), sc + Vector3(0, 1.85, 0), Color(0.95, 0.85, 0.55))
	var hat := CylinderMesh.new()
	hat.top_radius = 0.0
	hat.bottom_radius = 0.34
	hat.height = 0.32
	add_mesh(hat, sc + Vector3(0, 2.15, 0), Color(0.82, 0.6, 0.25))
	add_label("Piのはたけ", Vector3(4.2, 1.7, 3.6), 48)
	# 作業場の道具：木箱とじょうろ
	add_box(Vector3(0.7, 0.5, 0.5), Vector3(3.0, 0.25, 8.2), Color(0.66, 0.5, 0.33))
	add_mesh(ChibiBuilder.cylinder(0.14, 0.12, 0.26), Vector3(3.0, 0.63, 8.2), Color(0.35, 0.65, 0.85))
