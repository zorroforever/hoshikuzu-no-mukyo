extends "res://scenes/areas/area_base.gd"
## 自宅（屋内）。吹き抜けの2階建て：東側半分がロフト（2階）、階段を歩いて1階へ降り、北の壁のドアから外へ。
## 手前（南）の壁は低くしてカメラから中が見えるようにしている（見えない壁で移動は止める）。

const FLOOR2_Y := 2.6
const STAIR_X := -0.6        # 階段の中心 x
const STAIR_W := 1.2
const STAIR_TOP_Z := -2.3    # 階段の上端（ロフト側の踊り場に接する）
const STAIR_BOTTOM_Z := 2.1  # 階段の下端（1階の床）
const WALL_H := 4.4

var stairs_slope: StaticBody3D


func _init() -> void:
	area_id = "home_interior"


func _build() -> void:
	var wall := Color(0.96, 0.9, 0.8)
	var wood := Color(0.72, 0.52, 0.34)
	var wood_dark := Color(0.55, 0.38, 0.24)

	# 1階の床
	add_ground(Vector2(8.2, 7.2), Vector3.ZERO, Color(0.8, 0.64, 0.45))
	add_visual_box(Vector3(2.0, 0.02, 2.4), Vector3(-2.2, 0.01, 0.6), Color(0.55, 0.7, 0.9))  # ラグ

	# 壁：北（ドアの穴つき）、西、東。南は低い腰壁＋見えない壁。
	add_box(Vector3(0.5, WALL_H, 0.2), Vector3(-3.75, WALL_H / 2, -3.6), wall)
	add_box(Vector3(6.1, WALL_H, 0.2), Vector3(0.95, WALL_H / 2, -3.6), wall)
	add_box(Vector3(1.4, WALL_H - 2.3, 0.2), Vector3(-2.8, 2.3 + (WALL_H - 2.3) / 2, -3.6), wall)  # ドア上
	add_box(Vector3(0.2, WALL_H, 7.4), Vector3(-4.1, WALL_H / 2, 0), wall)
	add_box(Vector3(0.2, WALL_H, 7.4), Vector3(4.1, WALL_H / 2, 0), wall)
	add_box(Vector3(8.4, 0.9, 0.2), Vector3(0, 0.45, 3.6), wall.darkened(0.05))
	add_invisible_wall(Vector3(8.4, 6.0, 0.2), Vector3(0, 3.0, 3.6))
	# 窓（見た目）
	for z in [-1.5, 1.5]:
		add_visual_box(Vector3(0.05, 1.0, 1.2), Vector3(-3.99, 1.6, z), Color(0.65, 0.85, 1.0))
		add_visual_box(Vector3(0.05, 0.9, 1.1), Vector3(3.99, 3.6, z), Color(0.65, 0.85, 1.0))

	# ドア（開いた扉は見た目のみ）と外の玄関マット、その先の行き止まり
	add_visual_box(Vector3(0.08, 2.2, 1.3), Vector3(-2.15, 1.1, -3.0), Color(0.5, 0.3, 0.18), Vector3(0, 0, 0))
	add_visual_box(Vector3(1.4, 0.02, 0.8), Vector3(-2.8, 0.01, -3.1), Color(0.75, 0.35, 0.3))
	add_box(Vector3(1.6, 0.2, 1.2), Vector3(-2.8, -0.1, -4.3), Color(0.5, 0.6, 0.4))
	add_invisible_wall(Vector3(2.0, 3.0, 0.2), Vector3(-2.8, 1.5, -4.9))
	add_exit("DoorExit", Vector3(1.3, 2.0, 0.6), Vector3(-2.8, 1.0, -3.4), "home_exterior", "from_home")
	add_label("出口", Vector3(-2.8, 2.6, -3.4), 48)

	# 2階（ロフト）の床と踊り場
	add_box(Vector3(4.0, 0.2, 7.0), Vector3(2.0, FLOOR2_Y - 0.1, 0.0), wood, Vector3.ZERO, "Loft")
	add_box(Vector3(STAIR_W, 0.2, 1.2), Vector3(STAIR_X, FLOOR2_Y - 0.1, -2.9), wood, Vector3.ZERO, "Landing")
	# ロフトの柱
	for z in [-3.3, 3.3]:
		add_box(Vector3(0.2, FLOOR2_Y, 0.2), Vector3(0.1, FLOOR2_Y / 2, z), wood_dark)

	# 手すり（ロフトの西端・踊り場の西端）
	add_box(Vector3(0.1, 0.9, 5.8), Vector3(0.05, FLOOR2_Y + 0.45, 0.6), wood_dark, Vector3.ZERO, "RailLoft")
	add_box(Vector3(0.1, 0.9, 1.2), Vector3(STAIR_X - STAIR_W / 2 - 0.05, FLOOR2_Y + 0.45, -2.9), wood_dark, Vector3.ZERO, "RailLanding")

	_build_stairs(wood, wood_dark)
	_build_furniture()

	# スポーン：ベッドの横（2階）と玄関（1階）
	add_spawn("bed", Vector3(2.2, FLOOR2_Y + 0.05, 0.6), 0.0)
	add_spawn("door", Vector3(-2.8, 0.05, -2.2), 180.0, 0.0)


## 階段：当たり判定は1枚のスロープ、見た目は段の箱。
func _build_stairs(wood: Color, wood_dark: Color) -> void:
	var run := STAIR_BOTTOM_Z - STAIR_TOP_Z
	var rise := FLOOR2_Y
	var theta := atan2(rise, run)
	var length := sqrt(run * run + rise * rise)
	var extra := 0.3  # 下端を床の中まで延ばして段差をなくす
	var thick := 0.2
	var normal := Vector3(0, cos(theta), sin(theta))
	var down_dir := Vector3(0, -sin(theta), cos(theta))
	var mid := Vector3(STAIR_X, rise / 2.0, (STAIR_TOP_Z + STAIR_BOTTOM_Z) / 2.0)
	var center := mid - normal * (thick / 2.0) + down_dir * (extra / 2.0)
	stairs_slope = add_box(Vector3(STAIR_W, thick, length + extra), center, Color(0, 0, 0, 0), Vector3(rad_to_deg(theta), 0, 0), "StairsSlope")

	var n := 13
	var dz := run / n
	for i in n:
		var top := rise - (i + 0.5) * (rise / n)
		var zc := STAIR_TOP_Z + (i + 0.5) * dz
		add_visual_box(Vector3(STAIR_W, top, dz), Vector3(STAIR_X, top / 2.0, zc), wood if i % 2 == 0 else wood.lightened(0.06))
	# 手すり（見た目）
	var rail := add_visual_box(Vector3(0.08, 0.08, length), Vector3(STAIR_X - STAIR_W / 2, rise / 2.0 + 0.85, (STAIR_TOP_Z + STAIR_BOTTOM_Z) / 2.0), wood_dark, Vector3(rad_to_deg(theta), 0, 0))
	rail.name = "StairRail"
	for i: int in [1, 6, 11]:
		var zc := STAIR_TOP_Z + (i + 0.5) * dz
		var top := rise - (i + 0.5) * (rise / n)
		add_visual_box(Vector3(0.06, 0.85, 0.06), Vector3(STAIR_X - STAIR_W / 2, top + 0.42, zc), wood_dark)


func _build_furniture() -> void:
	var y2 := FLOOR2_Y
	# ベッド（2階）
	add_box(Vector3(1.4, 0.4, 2.2), Vector3(3.1, y2 + 0.2, -2.2), Color(0.6, 0.42, 0.3), Vector3.ZERO, "Bed")
	add_visual_box(Vector3(1.3, 0.12, 1.6), Vector3(3.1, y2 + 0.46, -1.9), Color(0.6, 0.75, 1.0))
	add_visual_box(Vector3(0.9, 0.15, 0.45), Vector3(3.1, y2 + 0.48, -3.0), Color.WHITE)
	# 机と椅子、本棚（2階）
	add_box(Vector3(1.2, 0.75, 0.6), Vector3(3.4, y2 + 0.375, 2.6), Color(0.65, 0.48, 0.32))
	add_visual_box(Vector3(0.5, 0.35, 0.05), Vector3(3.4, y2 + 0.95, 2.85), Color(0.2, 0.22, 0.3))
	add_box(Vector3(0.4, 1.6, 1.2), Vector3(3.8, y2 + 0.8, 0.8), Color(0.5, 0.35, 0.25))
	for i in 4:
		add_visual_box(Vector3(0.3, 0.3, 0.15), Vector3(3.6, y2 + 0.35 + i * 0.35, 0.5 + (i % 2) * 0.3), Color.from_hsv(0.1 * i + 0.5, 0.5, 0.85))
	# 1階：テーブル、椅子、キッチン、植木
	add_box(Vector3(1.0, 0.7, 1.4), Vector3(-3.3, 0.35, 0.6), Color(0.7, 0.5, 0.32), Vector3.ZERO, "Table")
	for z in [-0.45, 1.65]:
		add_box(Vector3(0.45, 0.45, 0.45), Vector3(-3.3, 0.225, z), Color(0.6, 0.42, 0.28))
	add_box(Vector3(2.4, 0.9, 0.6), Vector3(2.2, 0.45, -3.15), Color(0.9, 0.9, 0.88), Vector3.ZERO, "Kitchen")
	add_visual_box(Vector3(2.4, 0.05, 0.62), Vector3(2.2, 0.92, -3.15), Color(0.45, 0.45, 0.5))
	add_box(Vector3(0.5, 0.5, 0.5), Vector3(-3.6, 0.25, 3.0), Color(0.75, 0.45, 0.3))
	add_mesh(ChibiBuilder.sphere(0.4), Vector3(-3.6, 0.85, 3.0), Color(0.35, 0.65, 0.35))
	# 天井の照明（見た目）
	add_mesh(ChibiBuilder.sphere(0.2), Vector3(-3.0, 3.6, 0.6), Color(1.0, 0.95, 0.7))
	var light := OmniLight3D.new()
	light.position = Vector3(-2.0, 3.2, 0.5)
	light.omni_range = 9.0
	light.light_energy = 1.2
	light.light_color = Color(1.0, 0.92, 0.78)
	add_child(light)
