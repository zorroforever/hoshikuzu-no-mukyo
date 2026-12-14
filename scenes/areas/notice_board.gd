extends Node3D
## 町の公共掲示板。調べるとクエスト一覧を開く。

const ChibiBuilder := preload("res://scenes/characters/chibi_builder.gd")

var interact_radius := 2.2


func _ready() -> void:
	add_to_group("interactable")
	add_to_group("notice_board")
	var wood := Color(0.55, 0.38, 0.24)
	for x in [-1.1, 1.1]:
		ChibiBuilder.add_mesh(self, ChibiBuilder.box(Vector3(0.15, 2.2, 0.15)), wood, Vector3(x, 1.1, 0))
	ChibiBuilder.add_mesh(self, ChibiBuilder.box(Vector3(2.4, 1.3, 0.1)), Color(0.78, 0.6, 0.4), Vector3(0, 1.45, 0))
	ChibiBuilder.add_mesh(self, ChibiBuilder.box(Vector3(2.6, 0.12, 0.4)), Color(0.7, 0.3, 0.25), Vector3(0, 2.2, 0))
	var papers := [Color(1, 1, 0.92), Color(0.9, 0.95, 1.0), Color(1, 0.92, 0.9)]
	for i in 3:
		ChibiBuilder.add_mesh(self, ChibiBuilder.box(Vector3(0.55, 0.7, 0.02)), papers[i], Vector3(-0.7 + i * 0.7, 1.45, 0.07), Vector3(0, 0, (i - 1) * 4.0))
	var body := StaticBody3D.new()
	var cs := CollisionShape3D.new()
	var shape := BoxShape3D.new()
	shape.size = Vector3(2.6, 2.2, 0.4)
	cs.shape = shape
	cs.position.y = 1.1
	body.add_child(cs)
	add_child(body)
	var label := ChibiBuilder.make_bubble(56, 600.0)
	label.text = "公共掲示板"
	label.position = Vector3(0, 2.75, 0)
	add_child(label)


func get_interact_prompt() -> String:
	return "掲示板を見る"


func interact(_player: Node) -> void:
	open_board()


## 掲示板 UI を開く。開けたら true。
func open_board() -> bool:
	var ui := get_tree().get_first_node_in_group("ui_root")
	if ui == null:
		return false
	ui.quest_board.open()
	return true
