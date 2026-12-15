extends "res://tests/test_case.gd"
## 物理込みの検証：入力（アクション）を模擬して2階から階段を歩いて降り、ドアから外へ出る。
## 外では黒猫に歩いて近づくと会話が自動で始まることも確かめる。

const MainScene := preload("res://scenes/main.tscn")
const MOVE_ACTIONS := ["move_forward", "move_back", "move_left", "move_right"]

var main: Node3D


func before_each() -> void:
	GameState.set_flag("wakeup_seen", true)   # 目覚めの演出は専用のテスト（test_items.gd）で見る
	main = MainScene.instantiate()
	tree().root.add_child(main)


func after_each() -> void:
	_release()
	if is_instance_valid(main):
		main.queue_free()
	await frames(2)


func _release() -> void:
	for a in MOVE_ACTIONS:
		Input.action_release(a)


## 目標地点に向かう入力を、カメラ基準のアクションの強さとして押す。
func _steer(player: Node3D, target: Vector3) -> float:
	var to := target - player.global_position
	to.y = 0
	var dist := to.length()
	_release()
	if dist < 0.01:
		return dist
	var dir := to / dist
	var forward := Vector3(0, 0, -1).rotated(Vector3.UP, player.cam_yaw)
	var right := Vector3(1, 0, 0).rotated(Vector3.UP, player.cam_yaw)
	var fx := dir.dot(right)
	var fy := dir.dot(forward)
	if fx > 0.01:
		Input.action_press("move_right", fx)
	elif fx < -0.01:
		Input.action_press("move_left", -fx)
	if fy > 0.01:
		Input.action_press("move_forward", fy)
	elif fy < -0.01:
		Input.action_press("move_back", -fy)
	return dist


func _walk_to(player: Node3D, target: Vector3, timeout_sec: float, area_id := "") -> bool:
	var deadline := Time.get_ticks_msec() + int(timeout_sec * 1000.0)
	while Time.get_ticks_msec() < deadline:
		if area_id != "" and SceneRouter.current_area_id != area_id:
			_release()
			return true  # エリアが切り替わった
		if _steer(player, target) < 0.25:
			_release()
			return true
		await tree().physics_frame
	_release()
	return check(false, "地点 %s に歩いて着けなかった（現在 %s）" % [str(target), str(player.global_position)])


func test_walk_downstairs_and_out_the_door() -> void:
	await wait_until(func() -> bool: return main.started, 5.0, "ゲーム開始")
	var player: CharacterBody3D = main.player
	check_eq(SceneRouter.current_area_id, "home_interior", "自宅から始まる")
	await physics_frames(10)
	check(player.global_position.y > 2.4, "2階でスポーンする（y=%.2f）" % player.global_position.y)
	check(player.is_on_floor(), "2階の床に立っている")

	var path := [
		Vector3(0.9, 0, -2.9),    # ロフトの北西の角
		Vector3(-0.6, 0, -2.9),   # 階段の上の踊り場
		Vector3(-0.6, 0, 2.9),    # 階段を降りきる
		Vector3(-1.9, 0, 2.9),
		Vector3(-1.9, 0, -2.3),
	]
	var min_y := player.global_position.y
	for i in path.size():
		if not await _walk_to(player, path[i], 10.0, "home_interior"):
			return
		min_y = minf(min_y, player.global_position.y)
		if i == 1:
			check(player.global_position.y > 2.4, "踊り場はまだ2階（y=%.2f）" % player.global_position.y)
	check(player.global_position.y < 0.3, "階段を歩いて1階に降りた（y=%.2f）" % player.global_position.y)
	check(player.is_on_floor(), "1階の床に立っている")

	# ドアへ歩くと home_exterior へ切り替わる
	await _walk_to(player, Vector3(-2.8, 0, -3.8), 10.0, "home_interior")
	await wait_until(func() -> bool: return SceneRouter.current_area_id == "home_exterior" and not SceneRouter.busy, 5.0, "ドアから外へ出る")
	check_eq(SceneRouter.current_area_id, "home_exterior", "庭に出た")

	# 黒猫に近づくと会話が自動で始まる
	var ui: CanvasLayer = main.ui
	await physics_frames(5)
	var cat: Node3D = SceneRouter.current_area.cat
	check(not ui.dialogue.is_open(), "スポーン直後は会話していない")
	var deadline := Time.get_ticks_msec() + 8000
	while not ui.dialogue.is_open() and Time.get_ticks_msec() < deadline:
		_steer(player, cat.global_position)
		await tree().physics_frame
	_release()
	check(ui.dialogue.is_open(), "黒猫に近づくと会話が自動で始まる")
	check_eq(ui.dialogue.current_speaker(), "サングラスの黒猫", "話者は黒猫")
	# 会話中は動けない
	var pos := player.global_position
	Input.action_press("move_right", 1.0)
	await physics_frames(20)
	_release()
	check(player.global_position.distance_to(pos) < 0.1, "会話中はプレイヤーが動かない")
	ui.close_all()


func test_gate_blocks_town_road_until_named() -> void:
	await wait_until(func() -> bool: return main.started, 5.0, "ゲーム開始")
	await SceneRouter.change_area("home_exterior", "from_town")
	var player: CharacterBody3D = main.player
	var area: Node3D = SceneRouter.current_area
	check(not area.is_town_road_open(), "名前が無いうちは道がふさがっている")
	# 東へ歩き続けても門で止まり、猫が理由を伝える
	var ui: CanvasLayer = main.ui
	var deadline := Time.get_ticks_msec() + 4000
	while Time.get_ticks_msec() < deadline and not ui.dialogue.is_open():
		_steer(player, Vector3(23, 0, 0.6))
		await tree().physics_frame
	_release()
	check(ui.dialogue.is_open(), "門の手前で猫が話しかけてくる")
	check("名前" in ui.dialogue.current_text() or "町" in ui.dialogue.current_text(), "通れない理由を伝える: %s" % ui.dialogue.current_text())
	check(player.global_position.x < 19.3, "門を越えていない（x=%.2f）" % player.global_position.x)
	check_eq(SceneRouter.current_area_id, "home_exterior", "町へは行けていない")
	ui.close_all()
