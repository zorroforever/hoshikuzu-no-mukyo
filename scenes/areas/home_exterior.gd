extends "res://scenes/areas/area_base.gd"
## 自宅の庭（屋外）。ドアの近くにサングラスの黒猫。東の道の先が町。
## 名前が決まる（tutorial_done）まで町への道は門でふさがっている。

const BlackCatScene := preload("res://scenes/characters/black_cat.tscn")

var cat: Node3D
var gate: StaticBody3D
var town_exit: Area3D


func _init() -> void:
	area_id = "home_exterior"


func _build() -> void:
	add_ground(Vector2(40, 30), Vector3(2, 0, 0), Color(0.55, 0.78, 0.45))
	_build_house()
	_build_garden()

	# 道（家のドア → 東の門）
	add_visual_box(Vector3(1.8, 0.02, 3.0), Vector3(-7, 0.01, -0.5), Color(0.85, 0.75, 0.55))
	add_visual_box(Vector3(27.0, 0.02, 2.4), Vector3(6.5, 0.01, 0.6), Color(0.85, 0.75, 0.55))

	# 柵（外周）。東側は道の部分だけ空いていて、門でふさぐ。
	var fence := Color(0.95, 0.95, 0.92)
	add_box(Vector3(0.2, 1.0, 28), Vector3(-15.5, 0.5, 0), fence)
	add_box(Vector3(34.8, 1.0, 0.2), Vector3(1.9, 0.5, -13.5), fence)
	add_box(Vector3(34.8, 1.0, 0.2), Vector3(1.9, 0.5, 13.5), fence)
	add_box(Vector3(0.2, 1.0, 11.8), Vector3(19.3, 0.5, -7.6), fence)
	add_box(Vector3(0.2, 1.0, 11.8), Vector3(19.3, 0.5, 8.8), fence)
	add_invisible_wall(Vector3(0.2, 4, 30), Vector3(-15.7, 2, 0))
	add_invisible_wall(Vector3(40, 4, 0.2), Vector3(2, 2, -13.7))
	add_invisible_wall(Vector3(40, 4, 0.2), Vector3(2, 2, 13.7))
	add_invisible_wall(Vector3(0.2, 4, 30), Vector3(22.0, 2, 0))
	add_invisible_wall(Vector3(2.6, 4, 0.2), Vector3(20.6, 2, -1.8))
	add_invisible_wall(Vector3(2.6, 4, 0.2), Vector3(20.6, 2, 3.0))

	add_label("町へ →", Vector3(17.5, 2.2, 0.6), 64)
	town_exit = add_exit("TownExit", Vector3(1.2, 2.0, 4.0), Vector3(20.9, 1.0, 0.6), "town", "from_home", "tutorial_done")

	# 門の手前で止められたときに猫が伝える
	var gate_talk := Area3D.new()
	gate_talk.name = "GateTalk"
	gate_talk.collision_layer = 0
	gate_talk.collision_mask = 2
	gate_talk.position = Vector3(18.0, 1.0, 0.6)
	var cs := CollisionShape3D.new()
	var shape := BoxShape3D.new()
	shape.size = Vector3(1.6, 2.0, 3.0)
	cs.shape = shape
	gate_talk.add_child(cs)
	add_child(gate_talk)
	gate_talk.body_entered.connect(_on_gate_talk)

	if not GameState.get_flag("tutorial_done", false):
		_build_gate()
	EventBus.flag_changed.connect(_on_flag_changed)

	# 黒猫（ドアの近く）
	cat = BlackCatScene.instantiate()
	cat.name = "BlackCat"
	cat.position = Vector3(-4.4, 0, 1.0)
	add_child(cat)

	# スポーン
	add_spawn("from_home", Vector3(-7, 0.05, 0.4), -90.0)
	add_spawn("from_town", Vector3(16.0, 0.05, 0.6), 90.0)


func _build_house() -> void:
	var wall := Color(0.98, 0.93, 0.85)
	add_box(Vector3(6, 4.4, 6), Vector3(-7, 2.2, -5), wall, Vector3.ZERO, "House")
	add_roof(Vector3(-7, 5.4, -5), Vector3(7.0, 2.0, 6.8), Color(0.85, 0.4, 0.35))
	add_visual_box(Vector3(1.2, 2.1, 0.1), Vector3(-7, 1.05, -1.97), Color(0.5, 0.3, 0.18))  # ドア
	add_mesh(ChibiBuilder.sphere(0.06), Vector3(-6.6, 1.05, -1.9), Color(1.0, 0.8, 0.3))
	for x in [-9, -5]:
		add_visual_box(Vector3(1.0, 0.9, 0.08), Vector3(x, 1.7, -1.97), Color(0.65, 0.85, 1.0))
		add_visual_box(Vector3(1.0, 0.9, 0.08), Vector3(x, 3.5, -1.97), Color(0.65, 0.85, 1.0))
	add_box(Vector3(0.6, 1.4, 0.6), Vector3(-5.5, 5.6, -6), Color(0.7, 0.4, 0.35))  # 煙突
	add_exit("HouseDoor", Vector3(1.4, 2.0, 0.6), Vector3(-7, 1.0, -1.6), "home_interior", "door")
	add_label("いえ", Vector3(-7, 2.7, -1.8), 48)


func _build_garden() -> void:
	add_tree(Vector3(-12, 0, 6), 1.1)
	add_tree(Vector3(-2, 0, 9), 0.9)
	add_tree(Vector3(8, 0, -8), 1.2)
	add_tree(Vector3(13, 0, 8), 1.0)
	add_tree(Vector3(-13, 0, -9), 1.0)
	var colors := [Color(1, 0.6, 0.7), Color(1, 0.9, 0.4), Color(0.7, 0.6, 1.0), Color(1, 1, 1)]
	var rng := RandomNumberGenerator.new()
	rng.seed = 7
	for i in 40:
		var p := Vector3(rng.randf_range(-14, 16), 0, rng.randf_range(-12, 12))
		if absf(p.z - 0.6) < 2.0 or (p.x < -3.5 and p.z < 1.0):
			continue
		add_flower(p, colors[i % colors.size()])
	# 花壇と郵便受け
	add_box(Vector3(3, 0.3, 1), Vector3(-2, 0.15, -2.5), Color(0.6, 0.4, 0.3))
	add_box(Vector3(0.15, 1.0, 0.15), Vector3(-3.6, 0.5, 2.6), Color(0.5, 0.35, 0.25))
	add_visual_box(Vector3(0.4, 0.3, 0.3), Vector3(-3.6, 1.1, 2.6), Color(0.9, 0.3, 0.3))


func _build_gate() -> void:
	gate = add_box(Vector3(0.3, 1.5, 5.0), Vector3(19.3, 0.75, 0.6), Color(0.6, 0.42, 0.28), Vector3.ZERO, "Gate")
	add_visual_box(Vector3(0.1, 0.5, 1.6), Vector3(-0.2, 0.3, 0), Color(1.0, 0.95, 0.7), Vector3.ZERO, gate)
	var sign_label := add_label("とおせんぼ", Vector3(0, 1.2, 0), 40)
	remove_child(sign_label)
	gate.add_child(sign_label)


## 町への道が開いているか。
func is_town_road_open() -> bool:
	return not is_instance_valid(gate) and town_exit.is_open()


func _on_flag_changed(flag: String, value: Variant) -> void:
	if flag == "tutorial_done" and bool(value) and is_instance_valid(gate):
		gate.queue_free()
		gate = null


func _on_gate_talk(body: Node3D) -> void:
	if body.is_in_group("player") and not GameState.get_flag("tutorial_done", false) and is_instance_valid(cat):
		cat.warn_gate()
