extends Node3D
## エリアの共通処理：スポーン地点、出口トリガー、プリミティブで地形を組む補助関数。
## 各エリアは _build() を実装する。見た目はフェーズ4で glb に差し替える前提の仮組み。

const ChibiBuilder := preload("res://scenes/characters/chibi_builder.gd")
const AreaExit := preload("res://scenes/areas/area_exit.gd")

@export var area_id := ""

var _spawns: Dictionary = {}   # spawn_id -> Transform3D
var _spawn_cam_yaw: Dictionary = {}   # spawn_id -> カメラのヨー（ラジアン）
var _mat_cache: Dictionary = {}


func _ready() -> void:
	_build()


func _build() -> void:
	pass


# ---------------------------------------------------------------- スポーン

## yaw_deg: キャラが向く方向（0 = -Z 方向）。cam_yaw_deg を省くとキャラの背後から見る。
func add_spawn(spawn_id: String, pos: Vector3, yaw_deg: float, cam_yaw_deg: float = NAN) -> void:
	if not is_nan(cam_yaw_deg):
		_spawn_cam_yaw[spawn_id] = deg_to_rad(cam_yaw_deg)
	var m := Marker3D.new()
	m.name = "Spawn_" + spawn_id
	m.position = pos
	m.rotation_degrees.y = yaw_deg
	add_child(m)
	_spawns[spawn_id] = m.transform


func get_spawn_transform(spawn_id: String) -> Transform3D:
	if _spawns.has(spawn_id):
		return global_transform * _spawns[spawn_id]
	push_warning("[%s] 不明なスポーン地点: %s" % [area_id, spawn_id])
	if not _spawns.is_empty():
		return global_transform * _spawns.values()[0]
	return global_transform


## スポーン時のカメラのヨー。指定が無ければ NAN。
func get_spawn_cam_yaw(spawn_id: String) -> float:
	return _spawn_cam_yaw.get(spawn_id, NAN)


func get_spawn_ids() -> Array:
	return _spawns.keys()


## 出口ノード（add_exit の node_name）のワールド座標。無ければ NAN のベクトル。
func get_exit_position(exit_name: String) -> Vector3:
	var n := get_node_or_null(exit_name) as Node3D
	if n == null:
		return Vector3(NAN, NAN, NAN)
	return n.global_position


# ---------------------------------------------------------------- 組み立て用

func mat(color: Color) -> StandardMaterial3D:
	var key := color.to_html()
	if not _mat_cache.has(key):
		_mat_cache[key] = ChibiBuilder.mat(color)
	return _mat_cache[key]


## 見た目だけの箱。
func add_visual_box(size: Vector3, pos: Vector3, color: Color, rot_deg := Vector3.ZERO, parent: Node3D = null) -> MeshInstance3D:
	var mi := MeshInstance3D.new()
	var bm := BoxMesh.new()
	bm.size = size
	mi.mesh = bm
	mi.material_override = mat(color)
	mi.position = pos
	mi.rotation_degrees = rot_deg
	(parent if parent != null else self).add_child(mi)
	return mi


## 半透明の材質（水など。キャッシュしない：アニメで色を変えてよい）。
func trans_mat(color: Color, glow := 0.0) -> StandardMaterial3D:
	var m := StandardMaterial3D.new()
	m.albedo_color = color
	m.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
	m.roughness = 0.2
	if glow > 0.0:
		m.emission_enabled = true
		m.emission = Color(color.r, color.g, color.b)
		m.emission_energy_multiplier = glow
	return m


## 点 p（XZ）が矩形（[minx, minz, maxx, maxz]）の margin 内側にあるか。
static func in_rects(p: Vector3, rects: Array, margin := 0.0) -> bool:
	for r in rects:
		if p.x > float(r[0]) - margin and p.x < float(r[2]) + margin and p.z > float(r[1]) - margin and p.z < float(r[3]) + margin:
			return true
	return false


## 見えない壁の物理レイヤー（プレイヤーは当たるがカメラの SpringArm は当たらない）。
const INVISIBLE_WALL_LAYER := 16


## 見えない壁（プレイヤーの移動範囲を区切るだけ）。
func add_invisible_wall(size: Vector3, pos: Vector3, rot_deg := Vector3.ZERO) -> StaticBody3D:
	var b := add_box(size, pos, Color(0, 0, 0, 0), rot_deg)
	b.collision_layer = INVISIBLE_WALL_LAYER
	return b


## 当たり判定つきの箱（StaticBody3D）。color.a == 0 なら見えない。
func add_box(size: Vector3, pos: Vector3, color: Color, rot_deg := Vector3.ZERO, node_name := "") -> StaticBody3D:
	var body := StaticBody3D.new()
	if node_name != "":
		body.name = node_name
	body.position = pos
	body.rotation_degrees = rot_deg
	body.collision_layer = 1
	body.collision_mask = 0
	var cs := CollisionShape3D.new()
	var shape := BoxShape3D.new()
	shape.size = size
	cs.shape = shape
	body.add_child(cs)
	if color.a > 0.0:
		var mi := MeshInstance3D.new()
		var bm := BoxMesh.new()
		bm.size = size
		mi.mesh = bm
		mi.material_override = mat(color)
		body.add_child(mi)
	add_child(body)
	return body


## 当たり判定つきの円柱（StaticBody3D）。見た目は color.a > 0 のときだけ。
func add_cylinder_body(radius: float, height: float, pos: Vector3, color: Color, node_name := "") -> StaticBody3D:
	var body := StaticBody3D.new()
	if node_name != "":
		body.name = node_name
	body.position = pos
	body.collision_layer = 1
	body.collision_mask = 0
	var cs := CollisionShape3D.new()
	var shape := CylinderShape3D.new()
	shape.radius = radius
	shape.height = height
	cs.shape = shape
	body.add_child(cs)
	if color.a > 0.0:
		var mi := MeshInstance3D.new()
		var cm := CylinderMesh.new()
		cm.top_radius = radius
		cm.bottom_radius = radius
		cm.height = height
		mi.mesh = cm
		mi.material_override = mat(color)
		body.add_child(mi)
	add_child(body)
	return body


func add_mesh(mesh: Mesh, pos: Vector3, color: Color, rot_deg := Vector3.ZERO, scl := Vector3.ONE, parent: Node3D = null) -> MeshInstance3D:
	var mi := MeshInstance3D.new()
	mi.mesh = mesh
	mi.material_override = mat(color)
	mi.position = pos
	mi.rotation_degrees = rot_deg
	mi.scale = scl
	(parent if parent != null else self).add_child(mi)
	return mi


## 地面（当たり判定つきの薄い箱、上面が y=0）。
func add_ground(size: Vector2, center: Vector3, color: Color) -> void:
	add_box(Vector3(size.x, 1.0, size.y), center + Vector3(0, -0.5, 0), color, Vector3.ZERO, "Ground")


## 出口トリガー。プレイヤーが入るとエリアを切り替える。
func add_exit(node_name: String, size: Vector3, pos: Vector3, target_area: String, target_spawn: String, required_flag := "") -> Area3D:
	var ex: Area3D = AreaExit.new()
	ex.name = node_name
	ex.position = pos
	ex.target_area = target_area
	ex.target_spawn = target_spawn
	ex.required_flag = required_flag
	var cs := CollisionShape3D.new()
	var shape := BoxShape3D.new()
	shape.size = size
	cs.shape = shape
	ex.add_child(cs)
	add_child(ex)
	return ex


func add_tree(pos: Vector3, s := 1.0) -> void:
	add_box(Vector3(0.4, 2.0, 0.4) * s, pos + Vector3(0, 1.0 * s, 0), Color(0.45, 0.3, 0.2))
	add_mesh(ChibiBuilder.sphere(1.2 * s), pos + Vector3(0, 2.6 * s, 0), Color(0.35, 0.65, 0.35))
	add_mesh(ChibiBuilder.sphere(0.8 * s), pos + Vector3(0.5 * s, 3.3 * s, 0.2 * s), Color(0.42, 0.72, 0.4))


func add_flower(pos: Vector3, color: Color) -> void:
	add_mesh(ChibiBuilder.cylinder(0.015, 0.015, 0.3), pos + Vector3(0, 0.15, 0), Color(0.3, 0.6, 0.3))
	add_mesh(ChibiBuilder.sphere(0.08), pos + Vector3(0, 0.32, 0), color)


func add_label(text: String, pos: Vector3, font_size := 64) -> Label3D:
	var l := ChibiBuilder.make_bubble(font_size, 900.0)
	l.text = text
	l.position = pos
	add_child(l)
	return l


## 切妻屋根（見た目のみ）。
func add_roof(center: Vector3, size: Vector3, color: Color) -> void:
	var prism := PrismMesh.new()
	prism.size = size
	add_mesh(prism, center, color)
