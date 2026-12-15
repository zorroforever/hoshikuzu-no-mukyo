extends "res://scenes/areas/area_base.gd"
## 池。町の西側から入り、東は滝、南は森へ出られる。池のほとりに Gemini の天文台（作業場）がある。

const LAKE_CENTER := Vector3(0.0, 0.0, -7.0)
const LAKE_RADIUS := 5.5
const OBSERVATORY := Vector3(-12.0, 0.0, -8.0)

var _ripples: Array[MeshInstance3D] = []


func _init() -> void:
	area_id = "pond"


func _build() -> void:
	add_ground(Vector2(40, 30), Vector3.ZERO, Color(0.5, 0.74, 0.5))
	add_invisible_wall(Vector3(0.2, 4, 30), Vector3(-20.2, 2, 0))
	add_invisible_wall(Vector3(0.2, 4, 30), Vector3(20.2, 2, 0))
	add_invisible_wall(Vector3(40, 4, 0.2), Vector3(0, 2, -15.0))
	add_invisible_wall(Vector3(40, 4, 0.2), Vector3(0, 2, 14.8))

	_build_lake()
	_build_observatory()

	# 小道（町 ↔ 滝、池 ↔ 森）
	var path := Color(0.82, 0.74, 0.55)
	add_visual_box(Vector3(38.0, 0.02, 2.2), Vector3(0, 0.01, 0.0), path)
	add_visual_box(Vector3(2.2, 0.02, 14.0), Vector3(0, 0.011, 7.0), path)

	# まわりの木とあし
	for p in [Vector3(-16, 0, 8), Vector3(-16, 0, 12), Vector3(-9, 0, 12.5), Vector3(9, 0, 12.5), Vector3(15, 0, 12), Vector3(16, 0, 7.5),
			Vector3(-17, 0, -12), Vector3(17, 0, -12), Vector3(-6.5, 0, -13), Vector3(7, 0, -13.2), Vector3(16.5, 0, -6)]:
		add_tree(p, 1.0 + fmod(absf(p.x * 0.37), 0.4))
	var rng := RandomNumberGenerator.new()
	rng.seed = 11
	for i in 22:
		var a := rng.randf() * TAU
		var r := LAKE_RADIUS + rng.randf_range(0.6, 1.2)
		_add_reed(LAKE_CENTER + Vector3(cos(a) * r, 0, sin(a) * r))
	var cols := [Color(1, 1, 1), Color(1, 0.8, 0.9), Color(0.9, 0.9, 1.0)]
	for i in 26:
		var p := Vector3(rng.randf_range(-18, 18), 0, rng.randf_range(2.5, 13))
		if absf(p.z) > 1.4 and absf(p.x) > 1.4:
			add_flower(p, cols[i % cols.size()])

	# 出口とスポーン
	add_label("← 町へ", Vector3(-17.0, 2.2, 0.0), 56)
	add_exit("TownExit", Vector3(1.2, 2.0, 4.0), Vector3(-19.0, 1.0, 0.0), "town", "from_pond")
	add_label("森へ ↓", Vector3(0.0, 2.2, 12.0), 56)
	add_exit("ForestExit", Vector3(4.0, 2.0, 1.2), Vector3(0.0, 1.0, 13.8), "forest", "from_pond")
	add_label("滝へ →", Vector3(17.0, 2.2, 0.0), 56)
	add_exit("WaterfallExit", Vector3(1.2, 2.0, 4.0), Vector3(19.0, 1.0, 0.0), "waterfall", "from_pond")
	add_spawn("from_town", Vector3(-16.8, 0.05, 0.0), -90.0)
	add_spawn("from_forest", Vector3(0.0, 0.05, 11.6), 0.0)
	add_spawn("from_waterfall", Vector3(16.8, 0.05, 0.0), 90.0)


func _build_lake() -> void:
	# 岸（砂）→ 水面 → ゆらぐ波紋とスイレン。水の中には入れない。
	add_mesh(ChibiBuilder.cylinder(LAKE_RADIUS + 1.3, LAKE_RADIUS + 1.3, 0.04), LAKE_CENTER + Vector3(0, 0.02, 0), Color(0.9, 0.84, 0.64))
	var water := MeshInstance3D.new()
	var wm := CylinderMesh.new()
	wm.top_radius = LAKE_RADIUS
	wm.bottom_radius = LAKE_RADIUS
	wm.height = 0.06
	water.mesh = wm
	water.material_override = trans_mat(Color(0.3, 0.62, 0.9, 0.82), 0.25)
	water.position = LAKE_CENTER + Vector3(0, 0.05, 0)
	water.name = "Water"
	add_child(water)
	add_cylinder_body(LAKE_RADIUS - 0.1, 2.0, LAKE_CENTER + Vector3(0, 0.5, 0), Color(0, 0, 0, 0), "LakeBody")
	for i in 2:
		var ring := MeshInstance3D.new()
		var tm := TorusMesh.new()
		tm.inner_radius = 0.95
		tm.outer_radius = 1.0
		ring.mesh = tm
		var m := trans_mat(Color(1, 1, 1, 0.6))
		ring.material_override = m
		ring.position = LAKE_CENTER + Vector3(-1.5 + i * 3.0, 0.1, 0.5 - i * 1.5)
		ring.scale = Vector3(0.3, 0.3, 0.3)
		add_child(ring)
		_ripples.append(ring)
		var tw := ring.create_tween().set_loops()
		tw.tween_interval(i * 1.4)
		tw.tween_property(ring, "scale", Vector3(1.8, 1.0, 1.8), 2.8).from(Vector3(0.3, 1.0, 0.3))
		tw.parallel().tween_property(m, "albedo_color:a", 0.0, 2.8).from(0.6)
	for p in [Vector2(-2.5, 1.5), Vector2(1.5, -1.5), Vector2(3.2, 2.0), Vector2(-3.5, -2.5)]:
		var pad := add_mesh(ChibiBuilder.cylinder(0.45, 0.45, 0.03), LAKE_CENTER + Vector3(p.x, 0.1, p.y), Color(0.3, 0.7, 0.4))
		pad.name = "LilyPad"
		add_mesh(ChibiBuilder.sphere(0.12), LAKE_CENTER + Vector3(p.x, 0.16, p.y), Color(1.0, 0.75, 0.85))
	# 岸の石
	for i in 8:
		var a := float(i) / 8.0 * TAU + 0.3
		var r := LAKE_RADIUS + 0.15
		add_mesh(ChibiBuilder.sphere(0.3), LAKE_CENTER + Vector3(cos(a) * r, 0.12, sin(a) * r), Color(0.62, 0.62, 0.66), Vector3.ZERO, Vector3(1.2, 0.6, 1.0))


func _add_reed(p: Vector3) -> void:
	add_mesh(ChibiBuilder.cylinder(0.02, 0.03, 1.3), p + Vector3(0, 0.65, 0), Color(0.45, 0.62, 0.3), Vector3(0, 0, 4))
	add_mesh(ChibiBuilder.cylinder(0.05, 0.05, 0.25), p + Vector3(0.05, 1.3, 0), Color(0.6, 0.42, 0.25))


## Gemini の天文台：石の塔、ドーム、空へ向く望遠鏡、南向きの扉。
func _build_observatory() -> void:
	var c := OBSERVATORY
	add_cylinder_body(1.7, 4.2, c + Vector3(0, 2.1, 0), Color(0.86, 0.84, 0.95), "Observatory")
	var dome := add_mesh(ChibiBuilder.sphere(1.75), c + Vector3(0, 4.2, 0), Color(0.45, 0.4, 0.8), Vector3.ZERO, Vector3(1, 0.7, 1))
	dome.name = "Dome"
	# 望遠鏡（ドームのすき間から斜め上へ）
	add_mesh(ChibiBuilder.cylinder(0.16, 0.22, 2.0), c + Vector3(0.3, 5.0, -0.9), Color(0.95, 0.85, 0.4), Vector3(-50, 0, 0))
	add_visual_box(Vector3(1.2, 2.0, 0.08), c + Vector3(0, 1.0, 1.7), Color(0.4, 0.3, 0.55))   # 扉
	add_mesh(ChibiBuilder.sphere(0.06), c + Vector3(0.4, 1.0, 1.77), Color(1.0, 0.85, 0.3))
	# 星の飾り
	for i in 5:
		var a := float(i) / 5.0 * TAU
		add_mesh(ChibiBuilder.sphere(0.16), c + Vector3(cos(a) * 1.72, 3.3, sin(a) * 1.72), Color(1.0, 0.9, 0.4))
	add_label("天文台", c + Vector3(0, 6.3, 0), 48)
	# 作業場のまわり：小さな望遠鏡と机
	var tp := c + Vector3(2.6, 0, 2.6)
	for k in 3:
		var a := float(k) / 3.0 * TAU
		add_mesh(ChibiBuilder.cylinder(0.025, 0.025, 1.0), tp + Vector3(cos(a) * 0.25, 0.5, sin(a) * 0.25), Color(0.4, 0.35, 0.3), Vector3(sin(a) * 12, 0, -cos(a) * 12))
	add_mesh(ChibiBuilder.cylinder(0.08, 0.1, 0.8), tp + Vector3(0, 1.15, 0), Color(0.95, 0.85, 0.4), Vector3(-40, 0, 0))
	add_box(Vector3(1.0, 0.7, 0.6), c + Vector3(-2.6, 0.35, 2.4), Color(0.55, 0.45, 0.7))
