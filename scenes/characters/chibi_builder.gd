extends RefCounted
## プリミティブ（MeshInstance3D）でキャラクターの見た目を組み立てる。
## 前方は -Z、足元が y=0。フェーズ4で glb に差し替えるときは Visual ノードごと置き換える。

const SKIN := Color(1.0, 0.87, 0.78)


const TOON_SHADER := preload("res://shaders/cute_toon.gdshader")


## toon=true: cute_toon の ShaderMaterial（テカリなし・やわらかい影・淡いリムライト）。
## toon=false: 艶を残す StandardMaterial3D（黒猫のサングラスのレンズなど）。
static func mat(color: Color, toon := true, rough := 0.85, metal := 0.0) -> Material:
	if toon:
		var sm := ShaderMaterial.new()
		sm.shader = TOON_SHADER
		sm.set_shader_parameter("albedo", color)
		return sm
	var m := StandardMaterial3D.new()
	m.albedo_color = color
	m.roughness = rough
	m.metallic = metal
	return m


static func add_mesh(parent: Node3D, mesh: Mesh, color: Color, pos: Vector3, rot_deg := Vector3.ZERO, scl := Vector3.ONE, node_name := "") -> MeshInstance3D:
	var mi := MeshInstance3D.new()
	mi.mesh = mesh
	mi.material_override = mat(color)
	mi.position = pos
	mi.rotation_degrees = rot_deg
	mi.scale = scl
	if node_name != "":
		mi.name = node_name
	parent.add_child(mi)
	return mi


static func sphere(r: float) -> SphereMesh:
	var m := SphereMesh.new()
	m.radius = r
	m.height = r * 2.0
	m.radial_segments = 24
	m.rings = 12
	return m


static func cylinder(top: float, bottom: float, h: float) -> CylinderMesh:
	var m := CylinderMesh.new()
	m.top_radius = top
	m.bottom_radius = bottom
	m.height = h
	m.radial_segments = 24
	return m


static func capsule(r: float, h: float) -> CapsuleMesh:
	var m := CapsuleMesh.new()
	m.radius = r
	m.height = h
	return m


static func box(size: Vector3) -> BoxMesh:
	var m := BoxMesh.new()
	m.size = size
	return m


## 2頭身のちびキャラ（頭の直径 ≒ 体の高さ）。
## cfg: dress_color, hair_color, hat ("sunhat" | "cap" | "beret" | "none"), hat_color, ribbon_color,
##      outfit ("dress" | "tunic"), accent_color
## 戻り値の Node3D には腕のノード "ArmL" / "ArmR" と胴 "Body" があり、アニメーションで使う。
static func build_chibi(cfg: Dictionary) -> Node3D:
	var root := Node3D.new()
	root.name = "Chibi"
	var dress_color: Color = cfg.get("dress_color", Color.WHITE)
	var hair_color: Color = cfg.get("hair_color", Color(0.35, 0.22, 0.15))
	var outfit: String = cfg.get("outfit", "dress")

	var body := Node3D.new()
	body.name = "Body"
	root.add_child(body)

	# 足
	for sx in [-1.0, 1.0]:
		add_mesh(body, capsule(0.055, 0.2), SKIN, Vector3(0.07 * sx, 0.1, 0.0))
		add_mesh(body, sphere(0.065), cfg.get("shoe_color", Color(0.55, 0.35, 0.25)), Vector3(0.07 * sx, 0.03, -0.03), Vector3.ZERO, Vector3(1, 0.6, 1.3))

	# 胴（ワンピース or チュニック＋ズボン）
	if outfit == "dress":
		add_mesh(body, cylinder(0.12, 0.27, 0.42), dress_color, Vector3(0, 0.36, 0), Vector3.ZERO, Vector3.ONE, "Dress")
		add_mesh(body, cylinder(0.27, 0.275, 0.03), dress_color.darkened(0.08), Vector3(0, 0.16, 0))
	else:
		add_mesh(body, cylinder(0.1, 0.12, 0.14), cfg.get("pants_color", Color(0.3, 0.3, 0.38)), Vector3(0, 0.22, 0))
		add_mesh(body, cylinder(0.13, 0.21, 0.3), dress_color, Vector3(0, 0.42, 0), Vector3.ZERO, Vector3.ONE, "Tunic")
		# エプロン（アクセント色）
		add_mesh(body, box(Vector3(0.2, 0.22, 0.02)), cfg.get("accent_color", Color.WHITE), Vector3(0, 0.38, -0.17), Vector3(-12, 0, 0))
	# 襟
	add_mesh(body, cylinder(0.11, 0.13, 0.04), cfg.get("collar_color", Color.WHITE), Vector3(0, 0.56, 0))

	# 腕（肩を支点に回せるよう、支点ノードの下にメッシュを置く）
	for side in [["ArmL", -1.0], ["ArmR", 1.0]]:
		var pivot := Node3D.new()
		pivot.name = side[0]
		pivot.position = Vector3(0.15 * side[1], 0.52, 0)
		pivot.rotation_degrees = Vector3(0, 0, 12 * side[1])
		body.add_child(pivot)
		add_mesh(pivot, sphere(0.065), dress_color, Vector3(0, -0.02, 0))
		add_mesh(pivot, capsule(0.045, 0.24), SKIN, Vector3(0, -0.13, 0))

	# 頭
	var head := Node3D.new()
	head.name = "Head"
	head.position = Vector3(0, 0.82, 0)
	body.add_child(head)
	add_mesh(head, sphere(0.28), SKIN, Vector3.ZERO, Vector3.ZERO, Vector3.ONE, "Face")
	# 髪（後ろ寄りの少し大きい球＋後ろ髪＋前髪）
	add_mesh(head, sphere(0.295), hair_color, Vector3(0, 0.035, 0.06))
	add_mesh(head, sphere(0.2), hair_color, Vector3(0, 0.12, -0.12), Vector3.ZERO, Vector3(1.25, 0.5, 0.7))
	if cfg.get("long_hair", false):
		add_mesh(head, capsule(0.17, 0.55), hair_color, Vector3(0, -0.2, 0.17), Vector3.ZERO, Vector3(1.3, 1, 0.6))
	# 目と頬
	for sx in [-1.0, 1.0]:
		add_mesh(head, sphere(0.042), Color(0.12, 0.1, 0.18), Vector3(0.1 * sx, -0.02, -0.255), Vector3.ZERO, Vector3(0.8, 1.25, 0.5))
		add_mesh(head, sphere(0.012), Color.WHITE, Vector3(0.09 * sx + 0.012, 0.0, -0.278))
		add_mesh(head, sphere(0.035), Color(1.0, 0.62, 0.65), Vector3(0.16 * sx, -0.09, -0.22), Vector3.ZERO, Vector3(1, 0.6, 0.4))
	add_mesh(head, sphere(0.018), Color(0.85, 0.4, 0.4), Vector3(0, -0.12, -0.268), Vector3.ZERO, Vector3(1.4, 0.6, 0.5))

	# 帽子
	var hat: String = cfg.get("hat", "none")
	var hat_color: Color = cfg.get("hat_color", Color.WHITE)
	match hat:
		"sunhat":
			var h := Node3D.new()
			h.name = "Hat"
			h.position = Vector3(0, 0.17, 0.02)
			h.rotation_degrees = Vector3(-8, 0, 0)
			head.add_child(h)
			add_mesh(h, cylinder(0.46, 0.46, 0.025), hat_color, Vector3.ZERO, Vector3.ZERO, Vector3.ONE, "Brim")
			add_mesh(h, cylinder(0.2, 0.23, 0.17), hat_color, Vector3(0, 0.09, 0), Vector3.ZERO, Vector3.ONE, "Crown")
			add_mesh(h, cylinder(0.233, 0.233, 0.045), cfg.get("ribbon_color", Color(0.55, 0.75, 1.0)), Vector3(0, 0.035, 0), Vector3.ZERO, Vector3.ONE, "Ribbon")
		"cap":
			var c := Node3D.new()
			c.name = "Hat"
			c.position = Vector3(0, 0.16, 0)
			head.add_child(c)
			add_mesh(c, sphere(0.27), hat_color, Vector3.ZERO, Vector3.ZERO, Vector3(1.05, 0.55, 1.05))
			add_mesh(c, box(Vector3(0.3, 0.02, 0.2)), hat_color.darkened(0.15), Vector3(0, -0.02, -0.3))
		"beret":
			add_mesh(head, cylinder(0.24, 0.27, 0.09), hat_color, Vector3(0.04, 0.25, 0.02), Vector3(0, 0, -12), Vector3.ONE, "Hat")
		"headband":
			add_mesh(head, cylinder(0.3, 0.3, 0.05), hat_color, Vector3(0, 0.1, 0.02), Vector3(-10, 0, 0), Vector3.ONE, "Hat")
	return root


## サングラスをかけた小さな黒猫（座りポーズ）。
static func build_black_cat() -> Node3D:
	var root := Node3D.new()
	root.name = "Cat"
	var black := Color(0.08, 0.08, 0.1)
	var body := Node3D.new()
	body.name = "Body"
	root.add_child(body)
	# 胴（座り）と前足
	add_mesh(body, sphere(0.2), black, Vector3(0, 0.2, 0.04), Vector3.ZERO, Vector3(1.0, 1.15, 1.1))
	for sx in [-1.0, 1.0]:
		add_mesh(body, capsule(0.04, 0.2), black, Vector3(0.07 * sx, 0.1, -0.12))
		add_mesh(body, sphere(0.07), black, Vector3(0.13 * sx, 0.07, 0.08), Vector3.ZERO, Vector3(0.8, 0.8, 1.3))
	# 首輪（赤）＋鈴（金）
	var collar := TorusMesh.new()
	collar.inner_radius = 0.1
	collar.outer_radius = 0.125
	add_mesh(body, collar, Color(0.85, 0.15, 0.2), Vector3(0, 0.37, -0.02), Vector3(10, 0, 0))
	add_mesh(body, sphere(0.03), Color(1.0, 0.8, 0.2), Vector3(0, 0.33, -0.13))
	# しっぽ
	var tail := Node3D.new()
	tail.name = "Tail"
	tail.position = Vector3(0, 0.06, 0.2)
	body.add_child(tail)
	add_mesh(tail, capsule(0.03, 0.36), black, Vector3(0.1, 0.0, 0.06), Vector3(90, 0, 60))
	add_mesh(tail, capsule(0.03, 0.18), black, Vector3(0.2, 0.06, -0.04), Vector3(0, 0, 20))

	# 頭
	var head := Node3D.new()
	head.name = "Head"
	head.position = Vector3(0, 0.5, -0.02)
	body.add_child(head)
	add_mesh(head, sphere(0.15), black, Vector3.ZERO, Vector3.ZERO, Vector3(1.1, 0.95, 1.0))
	for sx in [-1.0, 1.0]:
		var ear := PrismMesh.new()
		ear.size = Vector3(0.1, 0.12, 0.05)
		add_mesh(head, ear, black, Vector3(0.09 * sx, 0.14, 0.01), Vector3(0, 0, -15 * sx))
		var inner := PrismMesh.new()
		inner.size = Vector3(0.06, 0.07, 0.02)
		add_mesh(head, inner, Color(0.9, 0.55, 0.6), Vector3(0.09 * sx, 0.13, -0.017), Vector3(0, 0, -15 * sx))
		# ひげ（白）
		add_mesh(head, box(Vector3(0.12, 0.004, 0.004)), Color(0.95, 0.95, 0.95), Vector3(0.12 * sx, -0.05, -0.12), Vector3(0, 0, 8 * sx))
	add_mesh(head, sphere(0.02), Color(0.95, 0.55, 0.6), Vector3(0, -0.035, -0.148))  # 鼻
	add_mesh(head, sphere(0.045), Color(0.15, 0.15, 0.17), Vector3(0, -0.06, -0.12), Vector3.ZERO, Vector3(1.4, 0.8, 0.8))  # 口元

	# サングラス：黒い光沢レンズ＋金のフレームとブリッジ
	var glasses := Node3D.new()
	glasses.name = "Sunglasses"
	glasses.position = Vector3(0, 0.025, -0.15)
	head.add_child(glasses)
	var gold := Color(0.95, 0.78, 0.3)
	for sx in [-1.0, 1.0]:
		var lens := MeshInstance3D.new()
		lens.mesh = cylinder(0.052, 0.052, 0.015)
		var lens_mat := mat(Color(0.02, 0.02, 0.03), false, 0.08, 0.6) as StandardMaterial3D
		lens_mat.emission_enabled = true   # Glow でふんわり光る反射
		lens_mat.emission = Color(0.55, 0.75, 1.0)
		lens_mat.emission_energy_multiplier = 0.35
		lens.material_override = lens_mat
		lens.position = Vector3(0.062 * sx, 0, -0.008)
		lens.rotation_degrees = Vector3(90, 0, 0)
		lens.name = "Lens"
		glasses.add_child(lens)
		var rim := TorusMesh.new()
		rim.inner_radius = 0.05
		rim.outer_radius = 0.06
		add_mesh(glasses, rim, gold, Vector3(0.062 * sx, 0, -0.008), Vector3(90, 0, 0))
		# つる
		add_mesh(glasses, box(Vector3(0.008, 0.01, 0.13)), gold, Vector3(0.12 * sx, 0.005, 0.06))
	add_mesh(glasses, box(Vector3(0.03, 0.012, 0.012)), gold, Vector3(0, 0.02, -0.01), Vector3.ZERO, Vector3.ONE, "Bridge")
	root.scale = Vector3.ONE * 0.75
	return root


## 吹き出し用の Label3D（同梱フォントを使う）。
static func make_bubble(font_size := 40, width := 520.0) -> Label3D:
	var l := Label3D.new()
	l.font = preload("res://assets/fonts/MPLUSRounded1c-Bold.ttf")
	l.font_size = font_size
	l.pixel_size = 0.0045
	l.billboard = BaseMaterial3D.BILLBOARD_ENABLED
	l.no_depth_test = true
	l.fixed_size = false
	l.modulate = Color(0.15, 0.12, 0.2)
	l.outline_modulate = Color(1, 1, 1, 0.95)
	l.outline_size = 14
	l.autowrap_mode = TextServer.AUTOWRAP_ARBITRARY
	l.width = width
	l.vertical_alignment = VERTICAL_ALIGNMENT_BOTTOM
	l.render_priority = 10
	l.outline_render_priority = 9
	return l
