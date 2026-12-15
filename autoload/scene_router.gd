extends Node
## エリアの切り替え。main.tscn が register() でコンテナとプレイヤーを渡す。
## change_area(area_id, spawn_id) はフェードアウト → エリア差し替え → スポーン位置へ移動 → フェードイン。
## await できる（切り替えが終わると戻る）。

signal area_changed(area_id: String, spawn_id: String)
## 古いエリアを取り除く直前（フェードアウト後）。NpcDirector がここで NPC の位置を記録して片付ける。
signal area_leaving(area_id: String)
## 帰還の巻物のような「瞬間移動」でエリアが替わった（area_changed のあとに出る）。
signal teleported(area_id: String, spawn_id: String)

const AREAS := {
	"home_interior": "res://scenes/areas/home_interior.tscn",
	"home_exterior": "res://scenes/areas/home_exterior.tscn",
	"town": "res://scenes/areas/town.tscn",
	"forest": "res://scenes/areas/forest.tscn",
	"pond": "res://scenes/areas/pond.tscn",
	"waterfall": "res://scenes/areas/waterfall.tscn",
	"snow_mountain": "res://scenes/areas/snow_mountain.tscn",
}

var fade_time := 0.35
var current_area_id: String = ""
var current_area: Node3D = null
var busy := false

var _container: Node3D = null
var _player: Node3D = null
var _fade_layer: CanvasLayer
var _fade_rect: ColorRect


func _ready() -> void:
	_fade_layer = CanvasLayer.new()
	_fade_layer.layer = 50
	add_child(_fade_layer)
	_fade_rect = ColorRect.new()
	_fade_rect.color = Color(0, 0, 0, 0)
	_fade_rect.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_fade_rect.set_anchors_preset(Control.PRESET_FULL_RECT)
	_fade_layer.add_child(_fade_rect)


func register(container: Node3D, player: Node3D) -> void:
	_container = container
	_player = player
	current_area = null
	current_area_id = ""
	busy = false
	_fade_rect.color.a = 0.0


func unregister(container: Node3D) -> void:
	if _container == container:
		_container = null
		_player = null
		current_area = null
		current_area_id = ""
		busy = false


func get_player() -> Node3D:
	return _player if is_instance_valid(_player) else null


func has_area(area_id: String) -> bool:
	return AREAS.has(area_id)


## エリアを切り替える。成功したら true。
func change_area(area_id: String, spawn_id: String, fade := true) -> bool:
	if busy:
		push_warning("[SceneRouter] 切り替え中のため無視: %s" % area_id)
		return false
	if not AREAS.has(area_id):
		push_warning("[SceneRouter] 不明なエリア: %s" % area_id)
		return false
	if not is_instance_valid(_container):
		push_warning("[SceneRouter] コンテナが登録されていません")
		return false
	busy = true
	if fade and fade_time > 0.0:
		await _fade_to(1.0)
	if not is_instance_valid(_container):
		busy = false
		return false

	if is_instance_valid(current_area):
		area_leaving.emit(current_area_id)
		_container.remove_child(current_area)
		current_area.queue_free()
	var packed: PackedScene = load(AREAS[area_id])
	var area: Node3D = packed.instantiate()
	_container.add_child(area)
	current_area = area
	current_area_id = area_id

	if is_instance_valid(_player):
		var xf: Transform3D = area.get_spawn_transform(spawn_id) if area.has_method("get_spawn_transform") else Transform3D.IDENTITY
		var cam_yaw: float = area.get_spawn_cam_yaw(spawn_id) if area.has_method("get_spawn_cam_yaw") else NAN
		if _player.has_method("teleport"):
			_player.teleport(xf, cam_yaw)
		else:
			_player.global_transform = xf
	area_changed.emit(area_id, spawn_id)

	if fade and fade_time > 0.0:
		await _fade_to(0.0)
	else:
		_fade_rect.color.a = 0.0
	busy = false
	return true


## 瞬間移動（帰還の巻物など）。通常の出口移動と同じ切り替えに、teleported を足したもの。
func teleport_to(area_id: String, spawn_id: String, fade := true) -> bool:
	var ok: bool = await change_area(area_id, spawn_id, fade)
	if ok:
		teleported.emit(area_id, spawn_id)
	return ok


func _fade_to(alpha: float) -> void:
	var tw := create_tween()
	tw.tween_property(_fade_rect, "color:a", alpha, fade_time)
	await tw.finished
