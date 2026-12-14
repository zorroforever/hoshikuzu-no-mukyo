extends Area3D
## 出口トリガー。プレイヤーが入ると SceneRouter.change_area() を呼ぶ。
## エリア読み込み直後の誤作動を防ぐため、少し待ってから有効になる。

signal blocked(exit: Area3D)

@export var target_area := ""
@export var target_spawn := ""
## 空でなければ、このフラグが立つまで通れない（blocked を出す）。
@export var required_flag := ""
@export var arm_delay := 0.4

var _armed := false


func _ready() -> void:
	collision_layer = 0
	collision_mask = 2
	monitorable = false
	body_entered.connect(_on_body_entered)


func _physics_process(delta: float) -> void:
	if not _armed:
		arm_delay -= delta
		if arm_delay <= 0.0:
			_armed = true
			# 有効になった時点ですでに中にいる場合は反応しない（スポーン直後の誤作動防止）
		return


func is_open() -> bool:
	return required_flag == "" or bool(GameState.get_flag(required_flag, false))


func _on_body_entered(body: Node3D) -> void:
	if not _armed or not body.is_in_group("player") or SceneRouter.busy:
		return
	if not is_open():
		blocked.emit(self)
		return
	trigger()


func trigger() -> void:
	SceneRouter.change_area(target_area, target_spawn)
