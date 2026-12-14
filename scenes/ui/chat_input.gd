extends Control
## 作業中の NPC へのチャット。送った発言は AgentBridge.interrupt() でエージェントに届き、
## 返答（say）は NPC の吹き出しに出る。

const UIStyle := preload("res://scenes/ui/ui_style.gd")

var line_edit: LineEdit
var _title: Label
var _npc: Node = null
var _open := false


func _ready() -> void:
	set_anchors_preset(Control.PRESET_FULL_RECT)
	mouse_filter = Control.MOUSE_FILTER_IGNORE
	var p := UIStyle.panel(Color(1, 1, 1, 0.96), Color(0.3, 0.55, 0.85))
	p.anchor_left = 0.2
	p.anchor_right = 0.8
	p.anchor_top = 1.0
	p.anchor_bottom = 1.0
	p.offset_top = -170
	p.offset_bottom = -30
	add_child(p)
	var v := VBoxContainer.new()
	p.add_child(v)
	_title = UIStyle.label("", 20, Color(0.2, 0.4, 0.7), true)
	v.add_child(_title)
	line_edit = LineEdit.new()
	line_edit.placeholder_text = "作業中のエージェントに伝えたいこと（Enter で送信、Esc で閉じる）"
	line_edit.add_theme_font_size_override("font_size", 22)
	line_edit.custom_minimum_size = Vector2(0, 44)
	line_edit.text_submitted.connect(func(t: String) -> void: submit(t))
	v.add_child(line_edit)
	visible = false
	QuestManager.quest_finished.connect(_on_quest_finished)


func open_for(npc: Node) -> void:
	if _open:
		close_chat()
	_npc = npc
	_title.text = "%sに話しかける（作業中の割り込み）" % npc.display_name
	line_edit.text = ""
	_open = true
	visible = true
	EventBus.push_modal(self)
	npc.begin_chat()
	line_edit.call_deferred("grab_focus")


func is_open() -> bool:
	return _open


## 発言を送る。送れたら true（チャットは閉じる）。
func submit(text: String) -> bool:
	if not _open or text.strip_edges() == "":
		return false
	var ok: bool = is_instance_valid(_npc) and _npc.send_chat(text)
	close_chat()
	if not ok:
		EventBus.toast("いまは話しかけられないみたい。")
	return ok


func close_chat() -> void:
	if not _open:
		return
	_open = false
	visible = false
	line_edit.release_focus()
	EventBus.pop_modal(self)
	if is_instance_valid(_npc):
		_npc.end_chat()
	_npc = null


func _on_quest_finished(qid: String, _status: String, _summary: String, _rewards: Dictionary) -> void:
	if not _open:
		return
	if not is_instance_valid(_npc) or _npc.quest_id == qid:
		close_chat()


func _input(event: InputEvent) -> void:
	if _open and event.is_action_pressed("ui_cancel"):
		get_viewport().set_input_as_handled()
		close_chat()
