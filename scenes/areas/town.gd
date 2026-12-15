extends "res://scenes/areas/area_base.gd"
## 町。広場の公共掲示板でクエストを受注すると、作業NPCが作業机へ移動して作業する。

const WorkerScene := preload("res://scenes/characters/worker_npc.tscn")
const NoticeBoard := preload("res://scenes/areas/notice_board.gd")
const Shopkeeper := preload("res://scenes/characters/shopkeeper.gd")

## 道具屋の屋台の中心（広場の西。カウンターは東＝広場側）。
const SHOP_POS := Vector3(-9.7, 0, 1.5)

## 作業NPCの配置：待機位置・向き・作業机
const WORKERS := {
	"sora": {"home": Vector3(-2.6, 0, 2.6), "facing": 180.0, "desk": Vector3(-7.0, 0, -3.6)},
	"kohaku": {"home": Vector3(2.6, 0, 2.6), "facing": 180.0, "desk": Vector3(7.0, 0, -3.6)},
}

var board: Node3D
var shopkeeper: Node3D
var workers: Dictionary = {}


func _init() -> void:
	area_id = "town"


func _build() -> void:
	add_ground(Vector2(44, 40), Vector3(0, 0, 0), Color(0.6, 0.8, 0.5))
	# 広場と道
	var plaza := ChibiBuilder.cylinder(7.5, 7.5, 0.04)
	add_mesh(plaza, Vector3(0, 0.02, -1), Color(0.86, 0.82, 0.74))
	add_visual_box(Vector3(3.0, 0.03, 12), Vector3(0, 0.015, 11), Color(0.85, 0.75, 0.55))

	# 外周の見えない壁と、町の家並み
	add_invisible_wall(Vector3(0.2, 4, 40), Vector3(-17, 2, 0))
	add_invisible_wall(Vector3(0.2, 4, 40), Vector3(17, 2, 0))
	add_invisible_wall(Vector3(34, 4, 0.2), Vector3(0, 2, -15))
	add_invisible_wall(Vector3(34, 4, 0.2), Vector3(0, 2, 16.5))
	_add_house(Vector3(-11, 0, -10), Vector3(5, 3.5, 4), Color(1.0, 0.88, 0.75), Color(0.35, 0.55, 0.8), "パン屋")
	_add_house(Vector3(0, 0, -11.5), Vector3(6, 4.2, 4), Color(0.92, 0.92, 1.0), Color(0.8, 0.35, 0.35), "役場")
	_add_house(Vector3(11, 0, -10), Vector3(5, 3.5, 4), Color(0.9, 1.0, 0.88), Color(0.55, 0.4, 0.75), "工房")
	_add_house(Vector3(-12, 0, 6), Vector3(4, 3.2, 5), Color(1.0, 0.95, 0.85), Color(0.85, 0.55, 0.3), "")
	_add_house(Vector3(12, 0, 6), Vector3(4, 3.2, 5), Color(0.95, 0.9, 1.0), Color(0.4, 0.6, 0.45), "")
	add_tree(Vector3(-14, 0, -3), 1.0)
	add_tree(Vector3(14, 0, -3), 1.0)
	add_tree(Vector3(-6, 0, 12), 0.9)
	add_tree(Vector3(6, 0, 12), 0.9)

	# 街灯（クエストの題材）とベンチ
	for x in [-4.5, 4.5]:
		add_box(Vector3(0.15, 3.0, 0.15), Vector3(x, 1.5, -4.5), Color(0.25, 0.25, 0.3))
		add_mesh(ChibiBuilder.sphere(0.22), Vector3(x, 3.1, -4.5), Color(1.0, 0.95, 0.7))
	for x in [-4.0, 4.0]:
		add_box(Vector3(1.6, 0.45, 0.5), Vector3(x, 0.225, 5.5), Color(0.6, 0.42, 0.28))

	# 公共掲示板
	board = NoticeBoard.new()
	board.name = "NoticeBoard"
	board.position = Vector3(0, 0, -5)
	add_child(board)

	_build_shop()

	# 作業机と作業NPC
	for id in WORKERS:
		var w: Dictionary = WORKERS[id]
		_add_desk(w.desk, QuestManager.WORKER_NAMES.get(id, id))
		var npc: CharacterBody3D = WorkerScene.instantiate()
		npc.name = "Worker_" + id
		npc.npc_id = id
		var work_pos: Vector3 = w.desk + Vector3(0, 0, 0.95)
		npc.setup(id, w.home, deg_to_rad(w.facing), work_pos, w.desk + Vector3(0, 0.8, 0))
		add_child(npc)
		npc.sync_with_quests()
		workers[id] = npc

	# 出口とスポーン
	add_exit("HomeExit", Vector3(4.0, 2.0, 1.0), Vector3(0, 1.0, 15.6), "home_exterior", "from_town")
	add_label("← 家へ", Vector3(0, 2.2, 14.5), 56)
	add_spawn("from_home", Vector3(0, 0.05, 12.0), 0.0)

	# 森（東）と池（西）への出口
	add_label("森へ →", Vector3(15.0, 2.2, 0.5), 56)
	add_exit("ForestExit", Vector3(1.0, 2.0, 4.0), Vector3(16.2, 1.0, 0.5), "forest", "from_town")
	add_spawn("from_forest", Vector3(14.6, 0.05, 0.5), 90.0)
	add_label("← 池へ", Vector3(-15.0, 2.2, -6.0), 56)
	add_exit("PondExit", Vector3(1.0, 2.0, 4.0), Vector3(-16.2, 1.0, -6.0), "pond", "from_town")
	add_spawn("from_pond", Vector3(-14.6, 0.05, -6.0), -90.0)


## 道具屋の屋台：カウンターの向こうに店主、背後に棚、上に縞の庇。
func _build_shop() -> void:
	var c := SHOP_POS
	var wood := Color(0.62, 0.44, 0.28)
	var wood_dark := Color(0.5, 0.34, 0.22)
	add_box(Vector3(0.9, 1.0, 3.2), c + Vector3(1.3, 0.5, 0), wood, Vector3.ZERO, "ShopCounter")
	add_visual_box(Vector3(1.1, 0.08, 3.4), c + Vector3(1.3, 1.04, 0), Color(0.85, 0.7, 0.5))
	# 背面と両脇の壁、棚
	add_box(Vector3(0.2, 2.4, 3.6), c + Vector3(-1.5, 1.2, 0), wood_dark)
	for z in [-1.7, 1.7]:
		add_box(Vector3(2.9, 2.4, 0.2), c + Vector3(-0.05, 1.2, z), wood_dark)
	for i in 3:
		add_visual_box(Vector3(0.35, 0.06, 3.2), c + Vector3(-1.3, 0.7 + i * 0.6, 0), wood)
	var goods := [Color(0.97, 0.94, 0.85), Color(0.35, 0.3, 0.3), Color(0.8, 0.3, 0.3), Color(0.3, 0.5, 0.78), Color(0.95, 0.8, 0.3)]
	for i in 3:
		for j in 5:
			var col: Color = goods[(i + j) % goods.size()]
			add_mesh(ChibiBuilder.cylinder(0.07, 0.07, 0.3), c + Vector3(-1.3, 0.87 + i * 0.6, -1.2 + j * 0.6), col, Vector3(90, 0, 0))
	# カウンターの上：巻物と筆立て
	for k in 3:
		add_mesh(ChibiBuilder.cylinder(0.06, 0.06, 0.5), c + Vector3(1.3, 1.16, -1.0 + k * 0.28), Color(0.97, 0.94, 0.85), Vector3(90, 0, 0))
	add_mesh(ChibiBuilder.cylinder(0.1, 0.1, 0.16), c + Vector3(1.3, 1.16, 1.0), Color(0.3, 0.3, 0.38))
	add_mesh(ChibiBuilder.cylinder(0.012, 0.012, 0.3), c + Vector3(1.28, 1.35, 1.0), Color(0.55, 0.35, 0.2), Vector3(0, 0, 8))
	# 柱と縞の庇（見た目のみ）
	for z in [-1.7, 1.7]:
		add_box(Vector3(0.14, 2.5, 0.14), c + Vector3(1.8, 1.25, z), wood_dark)
	for i in 6:
		var stripe := Color(0.9, 0.35, 0.3) if i % 2 == 0 else Color(1.0, 0.96, 0.88)
		add_visual_box(Vector3(0.6, 0.1, 3.8), c + Vector3(-1.1 + i * 0.6, 2.55 - i * 0.03, 0), stripe, Vector3(0, 0, -6))
	add_label("道具屋 ぬくもり堂", c + Vector3(1.3, 3.2, 0), 48)

	shopkeeper = Shopkeeper.new()
	shopkeeper.name = "Shopkeeper"
	shopkeeper.position = c + Vector3(0.0, 0, 0)
	shopkeeper.set_facing(deg_to_rad(-90.0))   # 広場（東）を向く
	add_child(shopkeeper)


func _add_house(pos: Vector3, size: Vector3, wall: Color, roof: Color, sign_text: String) -> void:
	add_box(size, pos + Vector3(0, size.y / 2, 0), wall)
	add_roof(pos + Vector3(0, size.y + 0.8, 0), Vector3(size.x + 0.8, 1.6, size.z + 0.6), roof)
	var front := pos.z + size.z / 2 + 0.03 if pos.z < 0 else pos.z - size.z / 2 - 0.03
	add_visual_box(Vector3(1.0, 1.8, 0.06), Vector3(pos.x, 0.9, front), Color(0.5, 0.32, 0.2))
	if sign_text != "":
		add_label(sign_text, Vector3(pos.x, size.y + 0.4, front + 0.2), 48)


func _add_desk(pos: Vector3, owner_name: String) -> void:
	add_box(Vector3(1.6, 0.75, 0.8), pos + Vector3(0, 0.375, 0), Color(0.7, 0.52, 0.35))
	# モニター（光る画面）とキーボード
	add_visual_box(Vector3(0.08, 0.35, 0.08), pos + Vector3(0, 0.92, -0.15), Color(0.2, 0.2, 0.22))
	add_visual_box(Vector3(0.9, 0.55, 0.06), pos + Vector3(0, 1.3, -0.18), Color(0.15, 0.15, 0.18))
	var screen := add_visual_box(Vector3(0.82, 0.47, 0.02), pos + Vector3(0, 1.3, -0.14), Color(0.3, 0.8, 1.0))
	var m := StandardMaterial3D.new()
	m.albedo_color = Color(0.3, 0.8, 1.0)
	m.emission_enabled = true
	m.emission = Color(0.3, 0.8, 1.0)
	m.emission_energy_multiplier = 1.5
	screen.material_override = m
	add_visual_box(Vector3(0.6, 0.03, 0.2), pos + Vector3(0, 0.765, 0.15), Color(0.9, 0.9, 0.92))
	add_label("%sの作業机" % owner_name, pos + Vector3(0, 0.45, 0.45), 30)


func get_worker(id: String) -> Node:
	return workers.get(id)
