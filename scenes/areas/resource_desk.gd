extends Node3D
## 調べると、1回だけ資源（お金・道具）をもらえる机。
## もらったかどうかは GameState のフラグ（cfg.flag）で覚えるので、セーブをまたいで1回きり。
## ふた巡り目以降は「もう何もない」。机の上の見た目（pickup_visual）はもらうと消える。
##
## cfg: { flag, name, gold, items {item_id: 個数}, give_lines, empty_lines }

signal taken

var interact_radius := 2.0
var cfg: Dictionary = {}
var pickup_visual: Node3D = null
var display_name := "机"


func setup(config: Dictionary) -> void:
	cfg = config
	display_name = str(config.get("name", "机"))
	add_to_group("interactable")
	add_to_group("resource_desk")


func _ready() -> void:
	refresh_visual()


func get_flag_name() -> String:
	return str(cfg.get("flag", ""))


func is_taken() -> bool:
	return GameState.get_flag(get_flag_name(), false)


func get_interact_prompt() -> String:
	return "%sを調べる" % display_name


func refresh_visual() -> void:
	if pickup_visual != null and is_instance_valid(pickup_visual):
		pickup_visual.visible = not is_taken()


## 調べる。まだなら資源をもらう（その場で所持品・所持金に入り、オートセーブ）。もらえたら true。
func interact(_player: Node = null) -> bool:
	var ui := get_tree().get_first_node_in_group("ui_root")
	if is_taken():
		if ui != null:
			ui.dialogue.show_lines("", cfg.get("empty_lines", ["もう何もない。"]))
		return false
	GameState.set_flag(get_flag_name(), true)
	var gold := int(cfg.get("gold", 0))
	if gold > 0:
		GameState.add_gold(gold)
	var items: Dictionary = cfg.get("items", {})
	for id in items:
		GameState.add_item(str(id), int(items[id]), Items.max_stack_of(str(id)))
	GameState.save_game()
	refresh_visual()
	EventBus.toast(str(cfg.get("toast", "")))
	taken.emit()
	if ui != null:
		ui.dialogue.show_lines("", cfg.get("give_lines", []))
	return true
