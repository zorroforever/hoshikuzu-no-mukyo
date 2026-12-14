extends CharacterBody3D
## 主人公。カメラ基準の移動（WASD / 矢印）、E で調べる・話す、T で作業中の NPC にチャット。
## カメラは三人称の追従カメラ（SpringArm3D で壁にめり込まない）。Q / R・右ドラッグで回転。

const ChibiBuilder := preload("res://scenes/characters/chibi_builder.gd")

const SPEED := 4.0
const ACCEL := 14.0
const TURN_SPEED := 12.0
const CAM_PITCH_DEG := -32.0
const CAM_DISTANCE := 5.5
const CAM_HEIGHT := 0.9
const CAM_TURN_SPEED := 2.2
const CHAT_RADIUS := 3.0

var cam_yaw := 0.0
var interact_target: Node = null
var chat_target: Node = null

var _gravity: float = ProjectSettings.get_setting("physics/3d/default_gravity", 9.8)
var _walk_phase := 0.0
var _last_prompt := ""
var _last_safe := Transform3D.IDENTITY

@onready var visual: Node3D = $Visual
@onready var cam_rig: Node3D = $CameraRig
@onready var spring: SpringArm3D = $CameraRig/SpringArm
@onready var camera: Camera3D = $CameraRig/SpringArm/Camera
var _chibi: Node3D


func _ready() -> void:
	add_to_group("player")
	_chibi = ChibiBuilder.build_chibi({
		"dress_color": Color(0.98, 0.98, 1.0),
		"hair_color": Color(0.36, 0.22, 0.14),
		"hat": "sunhat",
		"hat_color": Color(1, 1, 1),
		"ribbon_color": Color(0.55, 0.75, 1.0),
		"collar_color": Color(0.75, 0.85, 1.0),
		"long_hair": true,
		"shoe_color": Color(0.95, 0.6, 0.55),
	})
	visual.add_child(_chibi)
	spring.spring_length = CAM_DISTANCE
	spring.add_excluded_object(get_rid())
	spring.collision_mask = 1
	_snap_camera()


## スポーン位置へ瞬間移動する（xf の向き＝キャラの向き。cam_yaw_rad を省くとキャラの背後から見る）。
func teleport(xf: Transform3D, cam_yaw_rad: float = NAN) -> void:
	global_position = xf.origin
	velocity = Vector3.ZERO
	var fwd := -xf.basis.z
	var yaw := atan2(-fwd.x, -fwd.z)
	visual.rotation.y = yaw
	cam_yaw = yaw if is_nan(cam_yaw_rad) else cam_yaw_rad
	_last_safe = Transform3D(Basis(), xf.origin)
	_snap_camera()
	reset_physics_interpolation()


func can_move() -> bool:
	return not EventBus.is_modal_open() and not SceneRouter.busy


## カメラの向きから見た移動入力をワールド方向に変換する。
func input_to_world(input: Vector2) -> Vector3:
	var forward := Vector3(0, 0, -1).rotated(Vector3.UP, cam_yaw)
	var right := Vector3(1, 0, 0).rotated(Vector3.UP, cam_yaw)
	return right * input.x + forward * (-input.y)


func _physics_process(delta: float) -> void:
	if not is_on_floor():
		velocity.y -= _gravity * delta
	var input := Vector2.ZERO
	if can_move():
		input = Input.get_vector("move_left", "move_right", "move_forward", "move_back")
		var turn := Input.get_axis("cam_left", "cam_right")
		cam_yaw -= turn * CAM_TURN_SPEED * delta
	var dir := input_to_world(input)
	if dir.length() > 1.0:
		dir = dir.normalized()
	var target := dir * SPEED
	var hv := Vector3(velocity.x, 0, velocity.z).lerp(target, clampf(ACCEL * delta, 0.0, 1.0))
	if not can_move():
		hv = Vector3.ZERO  # 会話・UI 中はその場で止まる
	velocity.x = hv.x
	velocity.z = hv.z
	if dir.length() > 0.05:
		visual.rotation.y = lerp_angle(visual.rotation.y, atan2(-dir.x, -dir.z), clampf(TURN_SPEED * delta, 0.0, 1.0))
	move_and_slide()

	if is_on_floor():
		_last_safe = Transform3D(Basis(), global_position)
	elif global_position.y < -15.0:
		global_position = _last_safe.origin
		velocity = Vector3.ZERO

	_animate(delta, hv.length())
	_update_camera(delta)
	_update_targets()


func _animate(delta: float, speed: float) -> void:
	if _chibi == null:
		return
	var body: Node3D = _chibi.get_node("Body")
	if speed > 0.3 and is_on_floor():
		_walk_phase += delta * speed * 3.2
		body.position.y = absf(sin(_walk_phase)) * 0.05
		var swing := sin(_walk_phase) * 25.0
		body.get_node("ArmL").rotation_degrees.x = swing
		body.get_node("ArmR").rotation_degrees.x = -swing
	else:
		body.position.y = lerpf(body.position.y, 0.0, clampf(delta * 10.0, 0, 1))
		body.get_node("ArmL").rotation_degrees.x = 0.0
		body.get_node("ArmR").rotation_degrees.x = 0.0


func _snap_camera() -> void:
	if cam_rig == null:
		return
	cam_rig.global_position = global_position + Vector3(0, CAM_HEIGHT, 0)
	cam_rig.rotation = Vector3(deg_to_rad(CAM_PITCH_DEG), cam_yaw, 0)


func _update_camera(delta: float) -> void:
	var goal := global_position + Vector3(0, CAM_HEIGHT, 0)
	cam_rig.global_position = cam_rig.global_position.lerp(goal, clampf(delta * 8.0, 0.0, 1.0))
	cam_rig.rotation = Vector3(deg_to_rad(CAM_PITCH_DEG), cam_yaw, 0)


func _unhandled_input(event: InputEvent) -> void:
	if event is InputEventMouseMotion and Input.is_mouse_button_pressed(MOUSE_BUTTON_RIGHT) and can_move():
		cam_yaw -= event.relative.x * 0.008
		return
	if not can_move():
		return
	if event.is_action_pressed("interact"):
		if interact_target != null and is_instance_valid(interact_target):
			get_viewport().set_input_as_handled()
			interact_target.interact(self)
	elif event.is_action_pressed("chat"):
		if chat_target != null and is_instance_valid(chat_target):
			get_viewport().set_input_as_handled()
			open_chat_with(chat_target)


## 作業中の NPC とのチャットを開く。
func open_chat_with(npc: Node) -> bool:
	var ui := get_tree().get_first_node_in_group("ui_root")
	if ui == null or not npc.has_method("is_working") or not npc.is_working():
		return false
	ui.chat_input.open_for(npc)
	return true


## 近くの調べられるもの・チャットできる NPC を探してヒントを出す。
func _update_targets() -> void:
	interact_target = find_interact_target()
	chat_target = find_chat_target()
	var parts: Array[String] = []
	if can_move():
		if interact_target != null:
			parts.append("[E] " + str(interact_target.get_interact_prompt()))
		if chat_target != null:
			parts.append("[T] %sとチャット" % chat_target.display_name)
	var prompt := "　".join(parts)
	if prompt != _last_prompt:
		_last_prompt = prompt
		EventBus.interact_prompt_changed.emit(prompt)


func find_interact_target() -> Node:
	var best: Node = null
	var best_d := INF
	for n in get_tree().get_nodes_in_group("interactable"):
		if not (n is Node3D) or not n.is_inside_tree():
			continue
		if n.has_method("can_interact") and not n.can_interact():
			continue
		var radius: float = n.get("interact_radius") if n.get("interact_radius") != null else 1.8
		var d := (n as Node3D).global_position.distance_to(global_position)
		if d <= radius and d < best_d:
			best = n
			best_d = d
	return best


func find_chat_target() -> Node:
	var best: Node = null
	var best_d := INF
	for n in get_tree().get_nodes_in_group("worker_npc"):
		if not n.is_inside_tree() or not n.is_working() or n.is_waiting_start():
			continue
		var d := (n as Node3D).global_position.distance_to(global_position)
		if d <= CHAT_RADIUS and d < best_d:
			best = n
			best_d = d
	return best
