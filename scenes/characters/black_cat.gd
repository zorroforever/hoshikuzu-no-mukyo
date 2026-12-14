extends Node3D
## 案内役のサングラスの黒猫。
## 初めて近づくと会話が自動で始まり、名前入力を開く。名前入りのセーブがあれば名前で挨拶する。

signal conversation_finished

const ChibiBuilder := preload("res://scenes/characters/chibi_builder.gd")

const INTRO_LINES := [
	"……よう。やっと起きてきたか。",
	"オレはこの家の見張り番さ。サングラスは気にするな、まぶしいのが苦手なだけだ。",
	"庭の東の道を抜けると町がある。町のやつらは掲示板の依頼をこなして暮らしてるんだ。",
	"で、おまえさん……名前は？",
]
const CANCEL_LINES := ["……名乗る気になったら、また声をかけてくれ。"]
const GATE_LINES := [
	"おっと、そっちは町への道だ。",
	"名前も知らないやつを通すわけにはいかないな。まずはオレと話をしよう。",
]

@export var interact_radius := 1.8
@export var auto_talk_radius := 2.4

var display_name := "サングラスの黒猫"
var talking := false
var _auto_armed := true
var _greeted := false
var _visual: Node3D
var _bubble: Label3D


func _ready() -> void:
	add_to_group("interactable")
	add_to_group("black_cat")
	_visual = ChibiBuilder.build_black_cat()
	add_child(_visual)
	_bubble = ChibiBuilder.make_bubble(34, 420.0)
	_bubble.position = Vector3(0, 0.85, 0)
	add_child(_bubble)
	# 小さな当たり判定（プレイヤーが猫をすり抜けないように）
	var body := StaticBody3D.new()
	var shape := CollisionShape3D.new()
	var cyl := CylinderShape3D.new()
	cyl.radius = 0.25
	cyl.height = 0.6
	shape.shape = cyl
	shape.position.y = 0.3
	body.add_child(shape)
	add_child(body)
	_idle_tween()


func _idle_tween() -> void:
	var tail: Node3D = _visual.get_node("Body/Tail")
	var tw := create_tween().set_loops()
	tw.tween_property(tail, "rotation_degrees:y", 18.0, 0.9).set_trans(Tween.TRANS_SINE)
	tw.tween_property(tail, "rotation_degrees:y", -18.0, 0.9).set_trans(Tween.TRANS_SINE)


func get_interact_prompt() -> String:
	return "黒猫と話す"


func can_interact() -> bool:
	return not talking


func interact(_player: Node) -> void:
	start_conversation()


func _physics_process(delta: float) -> void:
	var player := SceneRouter.get_player()
	if player == null:
		return
	var to_player := player.global_position - global_position
	to_player.y = 0
	var d := to_player.length()
	if d < 4.0 and d > 0.01:
		_visual.rotation.y = lerp_angle(_visual.rotation.y, atan2(-to_player.x, -to_player.z), clampf(delta * 4.0, 0, 1))
	if d > auto_talk_radius + 0.6:
		_auto_armed = true
	if talking or EventBus.is_modal_open() or SceneRouter.busy:
		return
	if d <= auto_talk_radius and _auto_armed:
		_auto_armed = false
		if not _is_registered():
			start_conversation()
		elif not _greeted:
			_greeted = true
			start_conversation()


func _is_registered() -> bool:
	return GameState.get_flag("tutorial_done", false) and GameState.has_name()


func _ui() -> Node:
	return get_tree().get_first_node_in_group("ui_root")


## 会話を始める（await できる）。名前がまだなら名前入力まで進む。
func start_conversation() -> void:
	if talking:
		return
	var ui := _ui()
	if ui == null:
		return
	talking = true
	if _is_registered():
		_greeted = true
		await ui.dialogue.show_lines(display_name, [
			"おかえり、%s。" % GameState.player_name,
			"町の掲示板には今日も依頼が貼ってあるぜ。東の道からどうぞ。",
		])
	else:
		await _run_intro(ui)
	talking = false
	conversation_finished.emit()


func _run_intro(ui: Node) -> void:
	await ui.dialogue.show_lines(display_name, INTRO_LINES)
	var nm: String = await ui.name_input.ask("名前を入力してください（1〜12文字）")
	if nm == "":
		await ui.dialogue.show_lines(display_name, CANCEL_LINES)
		return
	GameState.set_player_name(nm)
	await ui.dialogue.show_lines(display_name, [
		"%s、か。……悪くない名前だ。" % GameState.player_name,
		"町の掲示板で依頼を受けると、町の住人が代わりに手を動かしてくれる。",
		"報酬が入ったら、オレにも魚の一匹くらい……いや、なんでもない。さあ、行ってこい。",
	])
	GameState.set_flag("tutorial_done", true)
	GameState.save_game()
	EventBus.toast("町への道が開きました（オートセーブしました）")


## 町への道がふさがっているときに呼ばれる。
func warn_gate() -> void:
	if talking:
		return
	var ui := _ui()
	if ui == null:
		return
	talking = true
	await ui.dialogue.show_lines(display_name, GATE_LINES)
	talking = false
	_auto_armed = true


func say_bubble(text: String, seconds := 3.0) -> void:
	_bubble.text = text
	await get_tree().create_timer(seconds).timeout
	if _bubble.text == text:
		_bubble.text = ""
