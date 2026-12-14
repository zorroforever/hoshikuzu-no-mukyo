extends CanvasLayer
## UI のまとめ役。ゲーム内のノードは group "ui_root" から各 UI にたどり着く。

@onready var hud: Control = $HUD
@onready var dialogue: Control = $DialogueBox
@onready var name_input: Control = $NameInput
@onready var quest_board: Control = $QuestBoard
@onready var chat_input: Control = $ChatInput
@onready var approval: Control = $ApprovalDialog


func _ready() -> void:
	add_to_group("ui_root")


func is_any_open() -> bool:
	return dialogue.is_open() or name_input.is_open() or quest_board.is_open() or chat_input.is_open()


func close_all() -> void:
	if chat_input.is_open():
		chat_input.close_chat()
	if quest_board.is_open():
		quest_board.close_board()
	if name_input.is_open():
		name_input.cancel()
	if dialogue.is_open():
		dialogue.close_dialogue()
