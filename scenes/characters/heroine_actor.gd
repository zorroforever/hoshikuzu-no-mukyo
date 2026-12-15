extends CharacterBody3D
## ヒロインの表示層（NpcActor）。プレイヤーがいるエリアにだけ生まれ、NpcDirector（論理層）が決めた
## 「目的」に向かって歩く。どこへ行くか・いつ出口へ向かうかは NpcDirector が決め、ここは歩き方と見た目だけを持つ。
##
## 目的（goal）は Dictionary で、kind は次のどれか：
##   hold    その場に立ってプレイヤーのほうを向く
##   work    pos（作業位置）へ歩き、着いたら look（見る点）を向いて作業モーションを続ける
##   point   pos へ歩く（着いたら reached_point を1度出す）
##   exit    pos（出口の位置）へ歩く（着いたら reached_exit を1度出す）
##   player  プレイヤーのそばまで歩いて待つ（追いかける）
##   wander  rects（[minx, minz, maxx, maxz] の配列）の中をぶらぶら歩く
## 経路探索は行わず、目的へまっすぐ進んで、ぶつかるときは進路をずらす（探り歩き）。
## 長く詰まったら、目的の場所へ回り込んだことにして移す。

signal reached_exit(npc_id: String)
signal reached_point(npc_id: String)

const ChibiBuilder := preload("res://scenes/characters/chibi_builder.gd")

enum State { IDLE, WALK, WORK, TALK }
const STATE_NAMES := ["IDLE", "WALK", "WORK", "TALK"]

const WALK_SPEED := 2.4
## この距離（水平）以内で、かつ高さの差が NEAR_DY 未満なら「プレイヤーのそば」。
const NEAR_RADIUS := 2.6
const NEAR_DY := 1.2
## プレイヤーを追うときに止まる距離。
const STOP_RADIUS := 1.6
const ARRIVE_RADIUS := 0.2
const EXIT_REACH := 0.9
const STUCK_SECONDS := 3.0
const PROBE_LENGTH := 0.7

@export var npc_id := ""
var display_name := ""
var state: int = State.IDLE
var interact_radius := 2.8   # NEAR_RADIUS より広く（話しかけられたのに E が効かない隙間を作らない）

var _look: Dictionary = {}
var goal: Dictionary = {}
var _arrived := false
var _wander_target := Vector3.ZERO
var _has_wander_target := false
var _wander_wait := 0.0
var _stuck := 0.0
var _avoid_sign := 1.0
var _avoid_hold := 0.0
var _rng := RandomNumberGenerator.new()
var _gravity: float = ProjectSettings.get_setting("physics/3d/default_gravity", 9.8)
var _chibi: Node3D
var _name_label: Label3D
var _bubble: Label3D
var _bubble_clear_at := -1.0
var _work_tween: Tween
var _bob := 0.0


## 見た目の定義（data/heroines.json の look）を、色を Color に直した辞書にする。
static func parse_look(raw: Dictionary) -> Dictionary:
	var out := {}
	for k in raw:
		var v: Variant = raw[k]
		if v is String and str(k).ends_with("_color"):
			out[k] = Color.html(v)
		else:
			out[k] = v
	return out


## エリアに置く前に呼ぶ。look は parse_look() の結果。
func setup(id: String, name_text: String, look: Dictionary) -> void:
	npc_id = id
	display_name = name_text
	_look = look


func _ready() -> void:
	add_to_group("interactable")
	add_to_group("heroine")
	collision_layer = 4
	collision_mask = 1
	_rng.randomize()
	var cs := CollisionShape3D.new()
	cs.name = "Collision"
	var cap := CapsuleShape3D.new()
	cap.radius = 0.26
	cap.height = 1.1
	cs.shape = cap
	cs.position.y = 0.55
	add_child(cs)

	_chibi = ChibiBuilder.build_chibi(_look)
	var sc := float(_look.get("scale", 1.0))
	_chibi.scale = Vector3.ONE * sc
	_decorate(_chibi, _look.get("props", []))
	add_child(_chibi)

	var top := 1.32 * sc + (0.12 if _look.get("props", []).has("big_ribbon") else 0.0)
	_name_label = ChibiBuilder.make_bubble(34, 560.0)
	_name_label.text = display_name
	_name_label.modulate = (_look.get("dress_color", Color(0.3, 0.3, 0.5)) as Color).darkened(0.35)
	_name_label.position = Vector3(0, top, 0)
	_name_label.name = "NameLabel"
	add_child(_name_label)
	_bubble = ChibiBuilder.make_bubble(34, 560.0)
	_bubble.position = Vector3(0, top + 0.42, 0)
	_bubble.name = "Bubble"
	add_child(_bubble)


# ---------------------------------------------------------------- 見た目の小物

## 名前つきの小物を付ける（色や形で4人を見分ける目印）。
func _decorate(chibi: Node3D, props: Array) -> void:
	var body: Node3D = chibi.get_node("Body")
	var head: Node3D = body.get_node("Head")
	var arm_l: Node3D = body.get_node("ArmL")
	var arm_r: Node3D = body.get_node("ArmR")
	var accent: Color = _look.get("ribbon_color", Color.WHITE)
	var hair: Color = _look.get("hair_color", Color(0.3, 0.2, 0.1))
	var yellow := Color(1.0, 0.88, 0.3)
	for p in props:
		match str(p):
			"big_ribbon":
				for sx in [-1.0, 1.0]:
					ChibiBuilder.add_mesh(head, ChibiBuilder.sphere(0.13), accent, Vector3(0.14 * sx, 0.33, -0.02), Vector3.ZERO, Vector3(1.3, 0.8, 0.7), "RibbonWing")
				ChibiBuilder.add_mesh(head, ChibiBuilder.sphere(0.07), accent.darkened(0.2), Vector3(0, 0.33, -0.02), Vector3.ZERO, Vector3.ONE, "RibbonKnot")
			"skirt_frill":
				var ring := TorusMesh.new()
				ring.inner_radius = 0.25
				ring.outer_radius = 0.3
				ChibiBuilder.add_mesh(body, ring, Color(1, 1, 1), Vector3(0, 0.17, 0), Vector3.ZERO, Vector3(1, 0.7, 1), "Frill")
			"parasol":
				ChibiBuilder.add_mesh(body, ChibiBuilder.cylinder(0.012, 0.012, 1.0), Color(0.5, 0.35, 0.25), Vector3(0.32, 0.55, 0.05), Vector3(0, 0, -8), Vector3.ONE, "ParasolPole")
				var canopy := CylinderMesh.new()
				canopy.top_radius = 0.0
				canopy.bottom_radius = 0.42
				canopy.height = 0.22
				ChibiBuilder.add_mesh(body, canopy, Color(0.88, 0.3, 0.33), Vector3(0.29, 1.12, 0.05), Vector3(0, 0, -8), Vector3.ONE, "ParasolCanopy")
			"glasses":
				for sx in [-1.0, 1.0]:
					var rim := TorusMesh.new()
					rim.inner_radius = 0.052
					rim.outer_radius = 0.068
					ChibiBuilder.add_mesh(head, rim, Color(0.12, 0.12, 0.2), Vector3(0.105 * sx, -0.015, -0.273), Vector3(90, 0, 0), Vector3.ONE, "GlassRim")
				ChibiBuilder.add_mesh(head, ChibiBuilder.box(Vector3(0.06, 0.014, 0.014)), Color(0.12, 0.12, 0.2), Vector3(0, -0.005, -0.277), Vector3.ZERO, Vector3.ONE, "GlassBridge")
			"notebook":
				ChibiBuilder.add_mesh(arm_l, ChibiBuilder.box(Vector3(0.2, 0.26, 0.035)), Color(0.2, 0.32, 0.5), Vector3(0.0, -0.27, -0.09), Vector3(-15, 0, 0), Vector3.ONE, "Notebook")
				ChibiBuilder.add_mesh(arm_l, ChibiBuilder.box(Vector3(0.16, 0.22, 0.012)), Color(0.97, 0.96, 0.9), Vector3(0.0, -0.27, -0.112), Vector3(-15, 0, 0))
			"pencil":
				ChibiBuilder.add_mesh(head, ChibiBuilder.cylinder(0.014, 0.014, 0.22), yellow, Vector3(0.27, 0.1, -0.02), Vector3(0, 0, -25), Vector3.ONE, "Pencil")
				ChibiBuilder.add_mesh(head, ChibiBuilder.sphere(0.016), Color(0.95, 0.6, 0.65), Vector3(0.32, 0.2, -0.02))
			"twin_tails":
				for sx in [-1.0, 1.0]:
					ChibiBuilder.add_mesh(head, ChibiBuilder.capsule(0.09, 0.5), hair, Vector3(0.3 * sx, -0.12, 0.1), Vector3(0, 0, 14 * sx), Vector3.ONE, "TwinTail")
					ChibiBuilder.add_mesh(head, ChibiBuilder.sphere(0.06), yellow, Vector3(0.27 * sx, 0.12, 0.1), Vector3.ZERO, Vector3.ONE, "TailTie")
			"star_pins":
				for sx in [-1.0, 1.0]:
					_add_star(head, Vector3(0.2 * sx, 0.22, -0.17), 0.07, yellow, "StarPin")
			"star_pendant":
				_add_star(body, Vector3(0, 0.5, -0.19), 0.09, yellow, "StarPendant")
			"pom_poms":
				for sx in [-1.0, 1.0]:
					ChibiBuilder.add_mesh(head, ChibiBuilder.sphere(0.075), hair, Vector3(0.2 * sx, 0.3, 0.06), Vector3.ZERO, Vector3.ONE, "PomHair")
					ChibiBuilder.add_mesh(head, ChibiBuilder.sphere(0.1), Color(1.0, 0.96, 0.85), Vector3(0.26 * sx, 0.36, 0.06), Vector3.ZERO, Vector3.ONE, "PomPom")
			"backpack":
				ChibiBuilder.add_mesh(body, ChibiBuilder.box(Vector3(0.27, 0.3, 0.14)), Color(0.85, 0.36, 0.28), Vector3(0, 0.38, 0.23), Vector3.ZERO, Vector3.ONE, "Backpack")
				ChibiBuilder.add_mesh(body, ChibiBuilder.box(Vector3(0.28, 0.1, 0.16)), Color(0.7, 0.26, 0.2), Vector3(0, 0.5, 0.23))
				for sx in [-1.0, 1.0]:
					ChibiBuilder.add_mesh(body, ChibiBuilder.box(Vector3(0.03, 0.28, 0.03)), Color(0.55, 0.2, 0.15), Vector3(0.09 * sx, 0.4, 0.14))
			"pi_badge":
				ChibiBuilder.add_mesh(body, ChibiBuilder.cylinder(0.065, 0.065, 0.02), Color(1, 1, 1), Vector3(0.0, 0.44, -0.2), Vector3(90, 0, 0), Vector3.ONE, "PiBadge")
				var pi := Label3D.new()
				pi.name = "PiMark"
				pi.text = "π"
				pi.font = preload("res://assets/fonts/MPLUSRounded1c-Bold.ttf")
				pi.font_size = 60
				pi.pixel_size = 0.0018
				pi.modulate = Color(0.2, 0.45, 0.35)
				pi.rotation_degrees.y = 180.0
				pi.position = Vector3(0.0, 0.44, -0.212)
				body.add_child(pi)
	arm_r.visible = true


## 小さな星（四角を2枚重ねて45度ずらす）。
func _add_star(parent: Node3D, pos: Vector3, size: float, color: Color, node_name: String) -> void:
	var star := Node3D.new()
	star.name = node_name
	star.position = pos
	parent.add_child(star)
	ChibiBuilder.add_mesh(star, ChibiBuilder.box(Vector3(size, size, size * 0.3)), color, Vector3.ZERO)
	ChibiBuilder.add_mesh(star, ChibiBuilder.box(Vector3(size, size, size * 0.3)), color, Vector3.ZERO, Vector3(0, 0, 45))


# ---------------------------------------------------------------- 目的

func set_goal(g: Dictionary) -> void:
	goal = g.duplicate()
	_arrived = false
	_stuck = 0.0
	_has_wander_target = false
	_wander_wait = _rng.randf_range(0.3, 1.2)
	if str(goal.get("kind", "")) != "work" and state == State.WORK:
		_set_state(State.IDLE)


func goal_kind() -> String:
	return str(goal.get("kind", ""))


func has_arrived() -> bool:
	return _arrived


func state_name() -> String:
	return STATE_NAMES[state]


## プレイヤーのそばか（会話を始められる近さ）。
func is_near_player() -> bool:
	var p := SceneRouter.get_player()
	if p == null:
		return false
	var d := p.global_position - global_position
	return Vector2(d.x, d.z).length() <= NEAR_RADIUS and absf(d.y) < NEAR_DY


func distance_to_player() -> float:
	var p := SceneRouter.get_player()
	if p == null:
		return INF
	var d := p.global_position - global_position
	return Vector2(d.x, d.z).length()


## 会話に入る（その場に立ってプレイヤーを向く）。
func begin_talk() -> void:
	_set_state(State.TALK)


func end_talk() -> void:
	if state == State.TALK:
		_set_state(State.IDLE)


# ---------------------------------------------------------------- 毎フレーム

func _physics_process(delta: float) -> void:
	if _bubble_clear_at > 0.0 and Time.get_ticks_msec() / 1000.0 >= _bubble_clear_at:
		_bubble_clear_at = -1.0
		_bubble.text = ""
	if state == State.TALK:
		_stand(delta)
		_face_player(delta)
		return
	match goal_kind():
		"work":
			_do_work(delta)
		"point":
			_do_point(delta)
		"exit":
			_do_exit(delta)
		"player":
			_do_player(delta)
		"wander":
			_do_wander(delta)
		"hold":
			_stand(delta)
			_face_player(delta)
		_:
			_stand(delta)


func _do_work(delta: float) -> void:
	var pos: Vector3 = goal.get("pos", global_position)
	if state == State.WORK:
		_stand(delta)
		return
	if _walk_to(pos, ARRIVE_RADIUS, delta):
		_arrived = true
		_set_state(State.WORK)
		reached_point.emit(npc_id)


func _do_point(delta: float) -> void:
	if _arrived:
		_stand(delta)
		return
	if _walk_to(goal.get("pos", global_position), ARRIVE_RADIUS, delta):
		_arrived = true
		reached_point.emit(npc_id)


func _do_exit(delta: float) -> void:
	if _arrived:
		_stand(delta)
		return
	if _walk_to(goal.get("pos", global_position), EXIT_REACH, delta):
		_arrived = true
		reached_exit.emit(npc_id)


func _do_player(delta: float) -> void:
	var p := SceneRouter.get_player()
	if p == null:
		_stand(delta)
		return
	if _walk_to(p.global_position, STOP_RADIUS, delta):
		_face_player(delta)


func _do_wander(delta: float) -> void:
	if _has_wander_target:
		if _walk_to(_wander_target, ARRIVE_RADIUS, delta):
			_has_wander_target = false
			_wander_wait = _rng.randf_range(1.5, 4.0)
		return
	_stand(delta)
	_wander_wait -= delta
	if _wander_wait <= 0.0:
		_pick_wander_target()


func _pick_wander_target() -> void:
	var rects: Array = goal.get("rects", [])
	if rects.is_empty():
		_wander_wait = 2.0
		return
	var r: Array = rects[_rng.randi() % rects.size()]
	_wander_target = Vector3(_rng.randf_range(float(r[0]), float(r[2])), global_position.y, _rng.randf_range(float(r[1]), float(r[3])))
	_has_wander_target = true
	_stuck = 0.0


## target へ歩く。stop_dist 以内に着いたら true（立ち止まる）。
func _walk_to(target: Vector3, stop_dist: float, delta: float) -> bool:
	var to := target - global_position
	to.y = 0.0
	var dist := to.length()
	if dist <= stop_dist:
		_stand(delta)
		if stop_dist <= ARRIVE_RADIUS + 0.001:
			global_position = Vector3(target.x, global_position.y, target.z)
		_stuck = 0.0
		return true
	if state != State.WORK:
		_set_state(State.WALK)
	var dir := _avoid(to / dist, delta)
	velocity.x = dir.x * WALK_SPEED
	velocity.z = dir.z * WALK_SPEED
	_apply_gravity(delta)
	_turn_to(atan2(-dir.x, -dir.z), delta * 10.0)
	var before := global_position
	move_and_slide()
	_bob += delta * 11.0
	(_chibi.get_node("Body") as Node3D).position.y = absf(sin(_bob)) * 0.04
	if Vector2(global_position.x - before.x, global_position.z - before.z).length() < WALK_SPEED * delta * 0.25:
		_stuck += delta
		if _stuck > STUCK_SECONDS:
			_on_stuck(target)
	else:
		_stuck = 0.0
	return false


## 長く詰まったとき：目的の場所へ回り込んだことにする。
func _on_stuck(target: Vector3) -> void:
	_stuck = 0.0
	match goal_kind():
		"exit", "point", "work":
			global_position = Vector3(target.x, global_position.y, target.z)
		"wander":
			_pick_wander_target()
		"player":
			var from_player := global_position - target
			from_player.y = 0.0
			var dir := from_player.normalized() if from_player.length() > 0.01 else Vector3.RIGHT
			global_position = target + dir * (STOP_RADIUS + 0.2)


## 進行方向の先がふさがっていたら、少しずらした方向を返す（前を探って、空いている角度を選ぶ）。
func _avoid(dir: Vector3, delta: float) -> Vector3:
	_avoid_hold = maxf(_avoid_hold - delta, 0.0)
	var xf := global_transform
	xf.origin.y += 0.12
	var angles := [0.0, 30.0, 60.0, 90.0, 120.0]
	for a in angles:
		for s in ([_avoid_sign, -_avoid_sign] if a != 0.0 else [1.0]):
			var d: Vector3 = dir.rotated(Vector3.UP, deg_to_rad(float(a) * float(s)))
			if not test_move(xf, d * PROBE_LENGTH):
				if a != 0.0:
					_avoid_sign = float(s)
					_avoid_hold = 0.5
				return d
	return dir


func _stand(delta: float) -> void:
	velocity.x = move_toward(velocity.x, 0.0, 20.0 * delta)
	velocity.z = move_toward(velocity.z, 0.0, 20.0 * delta)
	_apply_gravity(delta)
	move_and_slide()
	if state == State.WALK:
		_set_state(State.IDLE)
	if state != State.WORK:
		(_chibi.get_node("Body") as Node3D).position.y = 0.0


func _apply_gravity(delta: float) -> void:
	if is_on_floor():
		velocity.y = 0.0
	else:
		velocity.y -= _gravity * delta


func _turn_to(yaw: float, weight: float) -> void:
	_chibi.rotation.y = lerp_angle(_chibi.rotation.y, yaw, clampf(weight, 0.0, 1.0))


func _face_player(delta: float) -> void:
	var p := SceneRouter.get_player()
	if p == null:
		return
	var to := p.global_position - global_position
	to.y = 0.0
	if to.length() > 0.05:
		_turn_to(atan2(-to.x, -to.z), delta * 8.0)


func _face_point(p: Vector3, instant := false) -> void:
	var to := p - global_position
	to.y = 0.0
	if to.length() < 0.01:
		return
	var yaw := atan2(-to.x, -to.z)
	if instant:
		_chibi.rotation.y = yaw
	else:
		_turn_to(yaw, 0.3)


# ---------------------------------------------------------------- 状態

func _set_state(s: int) -> void:
	if s == state:
		return
	if state == State.WORK:
		_stop_work_motion()
	state = s
	if s == State.WORK:
		_face_point(goal.get("look", global_position + Vector3(0, 0, -1)), true)
		_start_work_motion()


func _start_work_motion() -> void:
	_stop_work_motion()
	var body: Node3D = _chibi.get_node("Body")
	var arm_l: Node3D = body.get_node("ArmL")
	var arm_r: Node3D = body.get_node("ArmR")
	var head: Node3D = body.get_node("Head")
	_work_tween = create_tween().set_loops()
	_work_tween.tween_property(arm_l, "rotation_degrees:x", -70.0, 0.18)
	_work_tween.parallel().tween_property(arm_r, "rotation_degrees:x", -45.0, 0.18)
	_work_tween.parallel().tween_property(body, "position:y", 0.03, 0.18)
	_work_tween.parallel().tween_property(head, "rotation_degrees:z", 4.0, 0.18)
	_work_tween.tween_property(arm_l, "rotation_degrees:x", -45.0, 0.18)
	_work_tween.parallel().tween_property(arm_r, "rotation_degrees:x", -70.0, 0.18)
	_work_tween.parallel().tween_property(body, "position:y", 0.0, 0.18)
	_work_tween.parallel().tween_property(head, "rotation_degrees:z", -4.0, 0.18)


func _stop_work_motion() -> void:
	if _work_tween != null and _work_tween.is_valid():
		_work_tween.kill()
	_work_tween = null
	if _chibi == null:
		return
	var body: Node3D = _chibi.get_node("Body")
	body.position.y = 0.0
	body.get_node("ArmL").rotation_degrees.x = 0.0
	body.get_node("ArmR").rotation_degrees.x = 0.0
	body.get_node("Head").rotation_degrees.z = 0.0


func is_work_motion_running() -> bool:
	return _work_tween != null and _work_tween.is_valid() and _work_tween.is_running()


# ---------------------------------------------------------------- 吹き出し

func show_bubble(text: String, seconds := 0.0) -> void:
	_bubble.text = text
	_bubble_clear_at = (Time.get_ticks_msec() / 1000.0 + seconds) if seconds > 0.0 else -1.0


func get_bubble_text() -> String:
	return _bubble.text if _bubble != null else ""


func get_name_text() -> String:
	return _name_label.text if _name_label != null else display_name


# ---------------------------------------------------------------- 話しかけ

func get_interact_prompt() -> String:
	return "%sと話す" % display_name


func can_interact() -> bool:
	return state != State.TALK


func interact(_player: Node) -> void:
	NpcDirector.talk(npc_id)
