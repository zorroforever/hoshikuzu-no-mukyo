extends Node3D
## ゲームのルート。エリアのコンテナ・プレイヤー・UI を持ち、SceneRouter に登録する。
## 起動すると自宅2階（home_interior / bed）から始まる。
##
## 起動引数（`--` の後ろ）:
##   --new-game     セーブを消して最初から
##   --save=PATH    セーブファイルの場所（既定 user://save.json）
##   --fast-agents  エージェントのタスクを高速で進める（デバッグ用）
## デバッグキー: F9 = セーブを消して最初から

const VisualAtmosphereSetup := preload("res://scenes/effects/visual_atmosphere_setup.gd")

@onready var area_container: Node3D = $World/AreaContainer
@onready var player: CharacterBody3D = $World/Player
@onready var ui: CanvasLayer = $UI

var started := false
var atmosphere: Node


func _ready() -> void:
	atmosphere = VisualAtmosphereSetup.new()
	add_child(atmosphere)
	atmosphere.setup(self)
	SceneRouter.register(area_container, player)
	if not ("--no-auto-start" in OS.get_cmdline_user_args()):
		start_game()


func start_game() -> void:
	await SceneRouter.change_area("home_interior", "bed", false)
	started = true


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("debug_new_game"):
		get_viewport().set_input_as_handled()
		restart_new_game()


## セーブを消して最初からやり直す（F9）。
func restart_new_game() -> void:
	QuestManager.reset()
	GameState.new_game()
	EventBus.clear_modals()
	EventBus.toast("最初からやり直します")
	get_tree().reload_current_scene()


func _exit_tree() -> void:
	SceneRouter.unregister(area_container)
	EventBus.clear_modals()
