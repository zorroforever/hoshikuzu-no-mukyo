extends Node3D
## 道具屋「ぬくもり堂」の店主モコ（オリジナル）。
## 緑のエプロンに丸めがね、耳に筆をはさみ、背中に荷物の風呂敷を背負っている。
## 調べると（初めてはあいさつのあとで）ショップ画面が開く。近づくとこちらを向く。

const ChibiBuilder := preload("res://scenes/characters/chibi_builder.gd")

const FLAG_MET := "shop_met"
const LOOK := {
	"dress_color": Color(0.36, 0.62, 0.52), "hair_color": Color(0.82, 0.78, 0.7), "hat": "none",
	"outfit": "tunic", "accent_color": Color(0.98, 0.95, 0.85), "pants_color": Color(0.42, 0.34, 0.3),
	"collar_color": Color(0.95, 0.85, 0.4), "shoe_color": Color(0.5, 0.3, 0.2),
}

var interact_radius := 2.8
var display_name := "モコ"
var greeting_open := false   # あいさつの会話中

var _chibi: Node3D
var _bubble: Label3D
var _facing := 0.0   # 初期の向き（ラジアン）


func _ready() -> void:
	add_to_group("interactable")
	add_to_group("shopkeeper")
	display_name = Items.keeper_name
	_chibi = ChibiBuilder.build_chibi(LOOK)
	_chibi.rotation.y = _facing
	_decorate(_chibi)
	add_child(_chibi)
	_bubble = ChibiBuilder.make_bubble(30, 420.0)
	_bubble.position = Vector3(0, 1.75, 0)
	_bubble.text = "道具屋 %s" % display_name
	add_child(_bubble)
	var tw := create_tween().set_loops()
	var body: Node3D = _chibi.get_node("Body")
	tw.tween_property(body, "position:y", 0.03, 0.8).set_trans(Tween.TRANS_SINE)
	tw.tween_property(body, "position:y", 0.0, 0.8).set_trans(Tween.TRANS_SINE)


func set_facing(radians: float) -> void:
	_facing = radians
	if _chibi != null:
		_chibi.rotation.y = radians


## 目印の小物：丸めがね、耳にはさんだ筆、背中の風呂敷包み、腕に抱えた巻物。
func _decorate(chibi: Node3D) -> void:
	var body: Node3D = chibi.get_node("Body")
	var head: Node3D = body.get_node("Head")
	var gold := Color(0.9, 0.72, 0.25)
	for sx in [-1.0, 1.0]:
		var rim := TorusMesh.new()
		rim.inner_radius = 0.05
		rim.outer_radius = 0.065
		ChibiBuilder.add_mesh(head, rim, gold, Vector3(0.1 * sx, -0.01, -0.272), Vector3(90, 0, 0), Vector3.ONE, "GlassRim")
	ChibiBuilder.add_mesh(head, ChibiBuilder.box(Vector3(0.06, 0.012, 0.012)), gold, Vector3(0, 0.0, -0.275))
	# 耳にはさんだ筆
	ChibiBuilder.add_mesh(head, ChibiBuilder.cylinder(0.012, 0.012, 0.3), Color(0.55, 0.35, 0.2), Vector3(0.27, 0.12, -0.02), Vector3(0, 0, -25), Vector3.ONE, "Brush")
	ChibiBuilder.add_mesh(head, ChibiBuilder.sphere(0.03), Color(0.1, 0.1, 0.12), Vector3(0.34, 0.26, -0.02), Vector3.ZERO, Vector3(0.8, 1.4, 0.8))
	# 背中の風呂敷包み（結び目つき）
	ChibiBuilder.add_mesh(body, ChibiBuilder.sphere(0.24), Color(0.3, 0.5, 0.78), Vector3(0, 0.38, 0.27), Vector3.ZERO, Vector3(1.1, 1.0, 0.9), "Bundle")
	ChibiBuilder.add_mesh(body, ChibiBuilder.sphere(0.07), Color(0.3, 0.5, 0.78), Vector3(0, 0.62, 0.25))
	ChibiBuilder.add_mesh(body, ChibiBuilder.box(Vector3(0.38, 0.03, 0.03)), Color(0.95, 0.95, 0.9), Vector3(0, 0.4, 0.36))
	# 抱えた巻物
	ChibiBuilder.add_mesh(body, ChibiBuilder.cylinder(0.05, 0.05, 0.3), Color(0.97, 0.94, 0.85), Vector3(0.0, 0.34, -0.2), Vector3(0, 0, 90), Vector3.ONE, "Scroll")


func get_interact_prompt() -> String:
	return "%sと話す（道具屋）" % display_name


func interact(_player: Node = null) -> void:
	open_shop()


## 話しかける。初めてはあいさつのあとにショップを開く（await できる）。開けたら true。
func open_shop() -> bool:
	var ui := get_tree().get_first_node_in_group("ui_root")
	if ui == null or ui.shop.is_open() or greeting_open:
		return false
	if not GameState.get_flag(FLAG_MET, false):
		greeting_open = true
		GameState.set_flag(FLAG_MET, true)
		await ui.dialogue.show_lines(display_name, [
			"いらっしゃい！ここは道具屋「%s」。わたしは店主の%s。" % [Items.shop_name, display_name],
			"筆と墨、白紙の巻物、帰還の巻物。置いてあるのは、この3つだけだよ。",
			"白紙の巻物に筆で依頼を書くと、「依頼の巻物」になるの。書いたものは I キーの所持品でいつでも読めるよ。",
			"帰還の巻物は、どこにいても自宅の玄関まで一瞬で帰れる便利なもの。迷ったら一本どう？",
		])
		greeting_open = false
	ui.shop.open()
	return true


func _physics_process(delta: float) -> void:
	var player := SceneRouter.get_player()
	if player == null or _chibi == null:
		return
	var to_player := player.global_position - global_position
	to_player.y = 0
	if to_player.length() < 5.0 and to_player.length() > 0.01:
		_chibi.rotation.y = lerp_angle(_chibi.rotation.y, atan2(-to_player.x, -to_player.z), clampf(delta * 4.0, 0, 1))
