extends Node3D
## 流れ星。空から光の尾を引いて落ち、地面で光る星になる。E で拾うと QuestManager.collect_star が呼ばれる。
## プリミティブだけで組み立てる（モデルは使わない）。エリアの子として置くので、エリアを出ると一緒に消える。

const ChibiBuilder := preload("res://scenes/characters/chibi_builder.gd")

signal landed
signal collected

const START_OFFSET := Vector3(-16.0, 30.0, -10.0)   # 落ちはじめの位置（着地点からの差）
const REST_HEIGHT := 0.9                              # 着地した星が浮く高さ

var quest_id := ""
var fall_delay := 0.5
var fall_seconds := 1.5
var interact_radius := 2.2

var _t := 0.0
var _landed := false
var _collected := false
var _fall: Node3D
var _tail: MeshInstance3D
var _star: Node3D
var _spin: Node3D


static func glow_material(color: Color, alpha := 1.0, energy := 2.5) -> StandardMaterial3D:
	var m := StandardMaterial3D.new()
	m.albedo_color = Color(color.r, color.g, color.b, alpha)
	m.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	m.emission_enabled = true
	m.emission = color
	m.emission_energy_multiplier = energy
	if alpha < 1.0:
		m.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
	return m


func setup(qid: String, land_pos: Vector3) -> void:
	quest_id = qid
	position = land_pos


func _ready() -> void:
	add_to_group("shooting_star")
	_build_fall()
	_build_star()
	_star.visible = false
	_fall.visible = false


func _build_fall() -> void:
	_fall = Node3D.new()
	_fall.name = "Fall"
	add_child(_fall)
	var head := MeshInstance3D.new()
	head.name = "FallHead"
	head.mesh = ChibiBuilder.sphere(0.35)
	head.material_override = glow_material(Color(1.0, 0.96, 0.7), 1.0, 4.0)
	_fall.add_child(head)
	# 尾：頭から進行方向の逆へ細くなる（-Y 側が頭）。
	var d := (-START_OFFSET).normalized()
	_fall.basis = Basis(Quaternion(Vector3.UP, -d))
	var cone := CylinderMesh.new()
	cone.top_radius = 0.0
	cone.bottom_radius = 0.32
	cone.height = 7.0
	cone.radial_segments = 16
	_tail = MeshInstance3D.new()
	_tail.name = "FallTail"
	_tail.mesh = cone
	_tail.material_override = glow_material(Color(0.7, 0.85, 1.0), 0.55, 3.0)
	_tail.position = Vector3(0, 3.5, 0)
	_fall.add_child(_tail)
	_fall.position = START_OFFSET


func _build_star() -> void:
	_star = Node3D.new()
	_star.name = "Star"
	_star.position = Vector3(0, REST_HEIGHT, 0)
	add_child(_star)
	_spin = Node3D.new()
	_spin.name = "Spin"
	_star.add_child(_spin)
	var gold := Color(1.0, 0.86, 0.3)
	var core := MeshInstance3D.new()
	core.name = "StarCore"
	core.mesh = ChibiBuilder.sphere(0.26)
	core.material_override = glow_material(gold, 1.0, 3.0)
	_spin.add_child(core)
	# 4方向（上下左右）と前後にとがった光
	for i in 6:
		var dir := [Vector3.UP, Vector3.DOWN, Vector3.LEFT, Vector3.RIGHT, Vector3.FORWARD, Vector3.BACK][i] as Vector3
		var spike := MeshInstance3D.new()
		spike.name = "StarSpike%d" % i
		var cone := CylinderMesh.new()
		cone.top_radius = 0.0
		cone.bottom_radius = 0.12
		cone.height = 0.55
		cone.radial_segments = 8
		spike.mesh = cone
		spike.material_override = glow_material(Color(1.0, 0.95, 0.6), 1.0, 3.0)
		spike.position = dir * 0.4
		spike.basis = Basis(Quaternion(Vector3.UP, dir))
		_spin.add_child(spike)
	var light := OmniLight3D.new()
	light.name = "StarLight"
	light.light_color = Color(1.0, 0.9, 0.5)
	light.light_energy = 1.6
	light.omni_range = 7.0
	_star.add_child(light)


func _process(delta: float) -> void:
	if _collected:
		return
	_t += delta
	if not _landed:
		var k := (_t - fall_delay) / maxf(fall_seconds, 0.01)
		if k >= 1.0:
			_land()
		elif k >= 0.0:
			_fall.visible = true
			var e := k * k
			_fall.position = START_OFFSET.lerp(Vector3(0, REST_HEIGHT, 0), e)
		return
	_spin.rotation.y += delta * 1.8
	_star.position.y = REST_HEIGHT + sin(_t * 2.4) * 0.12


func is_landed() -> bool:
	return _landed


func is_collected() -> bool:
	return _collected


## 落ちる演出を飛ばして着地させる（テスト用）。
func skip_fall() -> void:
	if not _landed:
		_land()


func _land() -> void:
	if _landed:
		return
	_landed = true
	_fall.visible = false
	_star.visible = true
	add_to_group("interactable")
	# 着地の光
	var flash := MeshInstance3D.new()
	flash.name = "LandFlash"
	flash.mesh = ChibiBuilder.sphere(0.5)
	flash.material_override = glow_material(Color(1.0, 0.95, 0.7), 0.7, 3.0)
	flash.position = Vector3(0, REST_HEIGHT, 0)
	add_child(flash)
	var tw := flash.create_tween()
	tw.set_parallel(true)
	tw.tween_property(flash, "scale", Vector3.ONE * 5.0, 0.45)
	tw.tween_property(flash, "transparency", 1.0, 0.45)
	tw.chain().tween_callback(flash.queue_free)
	landed.emit()


# ---------------------------------------------------------------- 拾う（interactable）

func get_interact_prompt() -> String:
	return "流れ星を拾う"


func can_interact() -> bool:
	return _landed and not _collected


func interact(_player: Node) -> void:
	if not can_interact():
		return
	collect()


## 拾う。クエストを達成させ、星は光って消える。
func collect() -> void:
	if _collected:
		return
	_collected = true
	remove_from_group("interactable")
	QuestManager.collect_star(quest_id)
	collected.emit()
	var tw := create_tween()
	tw.set_parallel(true)
	tw.tween_property(_star, "scale", Vector3.ONE * 2.2, 0.35)
	tw.tween_property(_star, "position:y", REST_HEIGHT + 1.6, 0.35)
	tw.chain().tween_callback(queue_free)
