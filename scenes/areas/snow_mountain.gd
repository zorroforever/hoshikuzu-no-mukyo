extends "res://scenes/areas/area_base.gd"
## 雪山。滝の東。白い地面、奥にそびえる山と雪の斜面、降り続ける雪。西の出口だけの行き止まり。

const CLEAR_RECTS := [
	[-19.0, -2.5, 19.0, 2.5],
	[-14.5, -4.5, 12.5, 5.5],
	[-10.5, 5.5, 12.5, 11.5],
]


func _init() -> void:
	area_id = "snow_mountain"


func _build() -> void:
	var snow := Color(0.93, 0.96, 1.0)
	add_ground(Vector2(40, 30), Vector3.ZERO, snow)
	add_invisible_wall(Vector3(0.2, 4, 30), Vector3(-20.2, 2, 0))
	add_invisible_wall(Vector3(0.2, 4, 30), Vector3(19.8, 2, 0))
	add_invisible_wall(Vector3(40, 4, 0.2), Vector3(0, 2, -15.0))
	add_invisible_wall(Vector3(40, 4, 0.2), Vector3(0, 2, 14.8))

	_build_mountains()
	_build_props()
	_build_snowfall()

	add_label("← 滝へ", Vector3(-17.0, 2.2, 0.0), 56)
	add_exit("WaterfallExit", Vector3(1.2, 2.0, 4.0), Vector3(-19.0, 1.0, 0.0), "waterfall", "from_snow_mountain")
	add_spawn("from_waterfall", Vector3(-16.8, 0.05, 0.0), -90.0)


## 奥の山（見た目のみ）と、手前の雪の斜面（見た目のみ・歩ける範囲の外）。
func _build_mountains() -> void:
	var rock := Color(0.55, 0.6, 0.7)
	var white := Color(0.98, 0.99, 1.0)
	for m in [[-12.0, 16.0, 14.0], [4.0, 21.0, 18.0], [16.0, 14.0, 12.0], [-3.0, 11.0, 10.0]]:
		var x: float = m[0]
		var h: float = m[1]
		var w: float = m[2]
		var body := PrismMesh.new()
		body.size = Vector3(w, h, 9.0)
		add_mesh(body, Vector3(x, h / 2.0 - 0.5, -21.0), rock)
		var cap := PrismMesh.new()
		cap.size = Vector3(w * 0.46, h * 0.36, 9.2)
		add_mesh(cap, Vector3(x, h * 0.82 - 0.5, -21.0), white)
	# 斜面（北の端のゆるい雪の坂）
	add_visual_box(Vector3(34.0, 0.8, 5.0), Vector3(0, 0.9, -12.0), Color(0.88, 0.93, 1.0), Vector3(-14, 0, 0))
	add_visual_box(Vector3(12.0, 0.6, 4.0), Vector3(-12.0, 0.6, -9.5), Color(0.9, 0.95, 1.0), Vector3(-10, 8, 0))
	add_visual_box(Vector3(10.0, 0.6, 4.0), Vector3(13.0, 0.6, -9.0), Color(0.9, 0.95, 1.0), Vector3(-10, -8, 0))


func _build_props() -> void:
	var rng := RandomNumberGenerator.new()
	rng.seed = 5150
	var spots: Array[Vector3] = []
	var n := 0
	var tries := 0
	while n < 26 and tries < 500:
		tries += 1
		var p := Vector3(rng.randf_range(-18.5, 18.5), 0, rng.randf_range(-13.0, 13.5))
		if in_rects(p, CLEAR_RECTS, 1.2):
			continue
		var ok := true
		for q in spots:
			if q.distance_to(p) < 2.8:
				ok = false
				break
		if ok:
			spots.append(p)
			_add_pine(p, rng.randf_range(0.9, 1.4))
			n += 1
	# 岩
	var rocks := 0
	tries = 0
	while rocks < 10 and tries < 300:
		tries += 1
		var p := Vector3(rng.randf_range(-18.0, 18.0), 0, rng.randf_range(-12.5, 13.0))
		if in_rects(p, CLEAR_RECTS, 1.0):
			continue
		var s := rng.randf_range(0.6, 1.2)
		add_box(Vector3(1.3, 0.9, 1.0) * s, p + Vector3(0, 0.45 * s, 0), Color(0.62, 0.65, 0.72), Vector3(0, rng.randf() * 180.0, 0))
		add_visual_box(Vector3(1.0, 0.18, 0.8) * s, p + Vector3(0, 0.95 * s, 0), Color(1, 1, 1), Vector3(0, rng.randf() * 180.0, 0))
		rocks += 1
	# 雪だるま
	var sm := Vector3(6.0, 0, -7.5)
	add_mesh(ChibiBuilder.sphere(0.55), sm + Vector3(0, 0.5, 0), Color(1, 1, 1))
	add_mesh(ChibiBuilder.sphere(0.4), sm + Vector3(0, 1.3, 0), Color(1, 1, 1))
	add_mesh(ChibiBuilder.sphere(0.04), sm + Vector3(-0.1, 1.38, 0.34), Color(0.1, 0.1, 0.12))
	add_mesh(ChibiBuilder.sphere(0.04), sm + Vector3(0.1, 1.38, 0.34), Color(0.1, 0.1, 0.12))
	add_mesh(ChibiBuilder.cylinder(0.0, 0.05, 0.25), sm + Vector3(0, 1.3, 0.45), Color(1.0, 0.55, 0.2), Vector3(90, 0, 0))
	add_box(Vector3(0.9, 1.0, 0.9), sm + Vector3(0, 0.5, 0), Color(0, 0, 0, 0), Vector3.ZERO, "SnowmanBody")


func _add_pine(p: Vector3, s: float) -> void:
	add_box(Vector3(0.4, 1.0, 0.4) * s, p + Vector3(0, 0.5 * s, 0), Color(0.4, 0.3, 0.24))
	var tiers := [[1.5, 1.4, 1.2], [1.15, 1.3, 2.0], [0.8, 1.2, 2.7]]
	for t in tiers:
		var cone := CylinderMesh.new()
		cone.top_radius = 0.0
		cone.bottom_radius = float(t[0]) * s
		cone.height = float(t[1]) * s
		add_mesh(cone, p + Vector3(0, float(t[2]) * s, 0), Color(0.2, 0.45, 0.35))
		var cap := CylinderMesh.new()
		cap.top_radius = 0.0
		cap.bottom_radius = float(t[0]) * 0.72 * s
		cap.height = float(t[1]) * 0.55 * s
		add_mesh(cap, p + Vector3(0, (float(t[2]) + float(t[1]) * 0.25) * s, 0), Color(0.97, 0.98, 1.0))


func _build_snowfall() -> void:
	var snow := CPUParticles3D.new()
	snow.name = "Snowfall"
	snow.position = Vector3(0, 9.0, 0)
	snow.amount = 360
	snow.lifetime = 7.0
	snow.preprocess = 7.0
	snow.emission_shape = CPUParticles3D.EMISSION_SHAPE_BOX
	snow.emission_box_extents = Vector3(19.0, 0.3, 14.0)
	snow.direction = Vector3(0.15, -1, 0)
	snow.spread = 12.0
	snow.initial_velocity_min = 0.6
	snow.initial_velocity_max = 1.2
	snow.gravity = Vector3(0, -0.5, 0)
	snow.local_coords = false
	var m := SphereMesh.new()
	m.radius = 0.05
	m.height = 0.1
	var sm := StandardMaterial3D.new()
	sm.albedo_color = Color(1, 1, 1)
	sm.emission_enabled = true
	sm.emission = Color(1, 1, 1)
	sm.emission_energy_multiplier = 0.8
	m.material = sm
	snow.mesh = m
	add_child(snow)
