extends "res://scenes/areas/area_base.gd"
## 滝。北に崖と落ちる水、手前に滝つぼ。東の鍛冶場が Codex の作業場。池（西）と雪山（東）への出口がある。

const POOL_CENTER := Vector3(0.0, 0.0, -9.5)
const SMITHY := Vector3(10.0, 0.0, -6.0)

var _stripes: Array[MeshInstance3D] = []


func _init() -> void:
	area_id = "waterfall"


func _build() -> void:
	add_ground(Vector2(40, 30), Vector3.ZERO, Color(0.52, 0.66, 0.5))
	add_invisible_wall(Vector3(0.2, 4, 30), Vector3(-20.2, 2, 0))
	add_invisible_wall(Vector3(0.2, 4, 30), Vector3(20.2, 2, 0))
	add_invisible_wall(Vector3(40, 4, 0.2), Vector3(0, 2, -15.0))
	add_invisible_wall(Vector3(40, 4, 0.2), Vector3(0, 2, 14.8))

	_build_cliff_and_fall()
	_build_smithy()

	# 小道と岩・木
	var path := Color(0.8, 0.72, 0.56)
	add_visual_box(Vector3(38.0, 0.02, 2.2), Vector3(0, 0.01, 0.0), path)
	add_visual_box(Vector3(2.2, 0.02, 6.0), Vector3(10.0, 0.011, -3.0), path)
	var rng := RandomNumberGenerator.new()
	rng.seed = 77
	var clear := [[-19.0, -2.2, 19.0, 2.2], [-14.5, -3.5, 5.5, 6.5], [-14.5, 6.5, 14.5, 11.5], [6.5, -8.5, 13.5, 0.0], [-5.0, -13.0, 5.0, -5.5]]
	var rocks := 0
	var tries := 0
	while rocks < 14 and tries < 300:
		tries += 1
		var p := Vector3(rng.randf_range(-18.5, 18.5), 0, rng.randf_range(-13.5, 13.5))
		if in_rects(p, clear, 1.0):
			continue
		var s := rng.randf_range(0.5, 1.1)
		add_box(Vector3(1.4, 0.9, 1.1) * s, p + Vector3(0, 0.45 * s, 0), Color(0.55, 0.56, 0.6), Vector3(0, rng.randf() * 180, 0))
		rocks += 1
	var trees := 0
	tries = 0
	while trees < 14 and tries < 300:
		tries += 1
		var p := Vector3(rng.randf_range(-18.5, 18.5), 0, rng.randf_range(-13.5, 13.5))
		if in_rects(p, clear, 2.0):
			continue
		add_tree(p, rng.randf_range(0.9, 1.3))
		trees += 1

	# 出口とスポーン
	add_label("← 池へ", Vector3(-17.0, 2.2, 0.0), 56)
	add_exit("PondExit", Vector3(1.2, 2.0, 4.0), Vector3(-19.0, 1.0, 0.0), "pond", "from_waterfall")
	add_label("雪山へ →", Vector3(17.0, 2.2, 0.0), 56)
	add_exit("SnowExit", Vector3(1.2, 2.0, 4.0), Vector3(19.0, 1.0, 0.0), "snow_mountain", "from_waterfall")
	add_spawn("from_pond", Vector3(-16.8, 0.05, 0.0), -90.0)
	add_spawn("from_snow_mountain", Vector3(16.8, 0.05, 0.0), 90.0)


## 北の崖と、そこから落ちる水（流れる白い筋＋しぶき）、滝つぼ。
func _build_cliff_and_fall() -> void:
	add_box(Vector3(38, 12, 3), Vector3(0, 6, -13.5), Color(0.5, 0.46, 0.43), Vector3.ZERO, "Cliff")
	add_visual_box(Vector3(38, 1.0, 3.4), Vector3(0, 12.4, -13.4), Color(0.42, 0.62, 0.38))
	# 水の幕
	var fall := MeshInstance3D.new()
	var bm := BoxMesh.new()
	bm.size = Vector3(4.2, 11.6, 0.3)
	fall.mesh = bm
	fall.material_override = trans_mat(Color(0.55, 0.8, 1.0, 0.62), 0.4)
	fall.position = Vector3(0, 6.0, -11.85)
	fall.name = "Fall"
	add_child(fall)
	# 流れる筋（上から下へくり返し落ちる）
	for i in 5:
		var st := MeshInstance3D.new()
		var sm := BoxMesh.new()
		sm.size = Vector3(0.18, 1.8, 0.34)
		st.mesh = sm
		st.material_override = trans_mat(Color(1, 1, 1, 0.85), 0.8)
		st.position = Vector3(-1.6 + i * 0.8, 11.0, -11.84)
		add_child(st)
		_stripes.append(st)
		var tw := st.create_tween().set_loops()
		tw.tween_interval(float(i) * 0.37)
		tw.tween_property(st, "position:y", 1.2, 1.5 + 0.1 * float(i % 2)).from(11.0)
	# しぶき
	var mist := CPUParticles3D.new()
	mist.name = "Mist"
	mist.position = Vector3(0, 0.6, -11.0)
	mist.amount = 60
	mist.lifetime = 1.4
	mist.emission_shape = CPUParticles3D.EMISSION_SHAPE_BOX
	mist.emission_box_extents = Vector3(2.0, 0.2, 0.4)
	mist.direction = Vector3(0, 1, 0.6)
	mist.spread = 30.0
	mist.initial_velocity_min = 1.0
	mist.initial_velocity_max = 2.2
	mist.gravity = Vector3(0, -2.0, 0)
	var sm2 := SphereMesh.new()
	sm2.radius = 0.09
	sm2.height = 0.18
	sm2.material = trans_mat(Color(0.9, 0.97, 1.0, 0.7), 0.6)
	mist.mesh = sm2
	add_child(mist)
	# 滝つぼ
	var pool := MeshInstance3D.new()
	var pm := CylinderMesh.new()
	pm.top_radius = 3.6
	pm.bottom_radius = 3.6
	pm.height = 0.06
	pool.mesh = pm
	pool.material_override = trans_mat(Color(0.35, 0.68, 0.95, 0.85), 0.3)
	pool.position = POOL_CENTER + Vector3(0, 0.04, 0)
	pool.name = "Pool"
	add_child(pool)
	add_cylinder_body(3.3, 2.0, POOL_CENTER + Vector3(0, 0.5, 0), Color(0, 0, 0, 0), "PoolBody")
	for i in 7:
		var a := float(i) / 7.0 * TAU + 0.4
		add_mesh(ChibiBuilder.sphere(0.35), POOL_CENTER + Vector3(cos(a) * 3.75, 0.15, sin(a) * 3.75), Color(0.6, 0.6, 0.64), Vector3.ZERO, Vector3(1.2, 0.7, 1.0))


## Codex の鍛冶場：屋根と奥の壁、光る炉、金床、煙突。作業位置は金床の手前。
func _build_smithy() -> void:
	var c := SMITHY
	var wood := Color(0.5, 0.36, 0.26)
	add_box(Vector3(6.0, 3.0, 0.3), c + Vector3(0, 1.5, -1.6), Color(0.62, 0.58, 0.55), Vector3.ZERO, "SmithyBack")
	add_box(Vector3(0.3, 3.0, 3.6), c + Vector3(-3.0, 1.5, 0.2), Color(0.62, 0.58, 0.55))
	add_box(Vector3(0.3, 3.0, 3.6), c + Vector3(3.0, 1.5, 0.2), Color(0.62, 0.58, 0.55))
	for x in [-3.0, 3.0]:
		add_box(Vector3(0.25, 3.0, 0.25), c + Vector3(x, 1.5, 2.1), wood)
	add_roof(c + Vector3(0, 3.8, 0.2), Vector3(7.0, 1.6, 4.4), Color(0.35, 0.3, 0.32))
	# 炉（光る）と煙突
	add_box(Vector3(1.6, 1.1, 1.0), c + Vector3(-1.8, 0.55, -1.0), Color(0.4, 0.38, 0.38), Vector3.ZERO, "Forge")
	var glow := add_visual_box(Vector3(1.0, 0.5, 0.1), c + Vector3(-1.8, 0.55, -0.48), Color(1.0, 0.5, 0.2))
	var gm := StandardMaterial3D.new()
	gm.albedo_color = Color(1.0, 0.5, 0.2)
	gm.emission_enabled = true
	gm.emission = Color(1.0, 0.45, 0.1)
	gm.emission_energy_multiplier = 2.5
	glow.material_override = gm
	var tw := glow.create_tween().set_loops()
	tw.tween_property(gm, "emission_energy_multiplier", 1.2, 0.5)
	tw.tween_property(gm, "emission_energy_multiplier", 2.8, 0.5)
	add_box(Vector3(0.7, 3.4, 0.7), c + Vector3(-1.8, 3.9, -1.2), Color(0.42, 0.4, 0.4))
	# 金床（作業台）
	add_box(Vector3(0.9, 0.6, 0.6), c + Vector3(0, 0.3, 1.8), Color(0.3, 0.3, 0.34), Vector3.ZERO, "Anvil")
	add_visual_box(Vector3(1.3, 0.2, 0.5), c + Vector3(0, 0.72, 1.8), Color(0.26, 0.26, 0.3))
	add_visual_box(Vector3(0.35, 0.08, 0.1), c + Vector3(0.9, 0.82, 1.8), Color(0.26, 0.26, 0.3))
	add_label("鍛冶場", c + Vector3(0, 5.4, 0.2), 48)
	# 道具：たる、積んだ薪
	add_cylinder_body(0.4, 0.8, c + Vector3(2.2, 0.4, -0.9), Color(0.55, 0.38, 0.26))
	for i in 3:
		add_visual_box(Vector3(0.9, 0.18, 0.18), c + Vector3(-2.3, 0.1 + i * 0.19, 1.6), Color(0.55, 0.4, 0.28))
