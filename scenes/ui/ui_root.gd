extends CanvasLayer
## UI のまとめ役。ゲーム内のノードは group "ui_root" から各 UI にたどり着く。

@onready var hud: Control = $HUD
@onready var dialogue: Control = $DialogueBox
@onready var name_input: Control = $NameInput
@onready var quest_board: Control = $QuestBoard
@onready var chat_input: Control = $ChatInput
@onready var approval: Control = $ApprovalDialog
@onready var shop: Control = $ShopUI
@onready var inventory: Control = $InventoryUI
@onready var quest_log: Control = $QuestLog
@onready var scroll_writer: Control = $ScrollWriter
@onready var commission: Control = $CommissionUI


func _ready() -> void:
	add_to_group("ui_root")


func is_any_open() -> bool:
	return dialogue.is_open() or name_input.is_open() or quest_board.is_open() or chat_input.is_open() \
			or shop.is_open() or inventory.is_open() or quest_log.is_open() or scroll_writer.is_open() \
			or commission.is_open()


func close_all() -> void:
	if commission.is_open():
		commission.close_all()
	if scroll_writer.is_open():
		scroll_writer.cancel()
	if shop.is_open():
		shop.close_shop()
	if quest_log.is_open():
		quest_log.close_log()
	if inventory.is_open():
		inventory.close_inventory()
	if chat_input.is_open():
		chat_input.close_chat()
	if quest_board.is_open():
		quest_board.close_board()
	if name_input.is_open():
		name_input.cancel()
	if dialogue.is_open():
		dialogue.close_dialogue()
