extends Control
## 画面下の会話ウィンドウ。show_lines() は全行を読み終えるか閉じるまで待つ（await できる）。
## E / Enter / Space / クリックで次へ、Esc で閉じる。

signal closed
signal line_shown(index: int, text: String)

const UIStyle := preload("res://scenes/ui/ui_style.gd")

var _lines: Array = []
var _index := 0
var _open := false
var _speaker: Label
var _text: Label
var _next: Label


func _ready() -> void:
	set_anchors_preset(Control.PRESET_FULL_RECT)
	mouse_filter = Control.MOUSE_FILTER_IGNORE
	var p := UIStyle.panel(Color(1, 1, 1, 0.95))
	p.set_anchors_preset(Control.PRESET_CENTER_BOTTOM)
	p.anchor_left = 0.12
	p.anchor_right = 0.88
	p.anchor_top = 1.0
	p.anchor_bottom = 1.0
	p.offset_top = -190
	p.offset_bottom = -24
	p.mouse_filter = Control.MOUSE_FILTER_STOP
	p.gui_input.connect(_on_panel_input)
	add_child(p)
	var v := VBoxContainer.new()
	p.add_child(v)
	_speaker = UIStyle.label("", 22, Color(0.45, 0.3, 0.75), true)
	v.add_child(_speaker)
	_text = UIStyle.label("", 24)
	_text.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_text.size_flags_vertical = Control.SIZE_EXPAND_FILL
	v.add_child(_text)
	_next = UIStyle.label("▼ E / Enter で次へ　Esc で閉じる", 15, Color(0.5, 0.5, 0.6))
	_next.horizontal_alignment = HORIZONTAL_ALIGNMENT_RIGHT
	v.add_child(_next)
	visible = false


## 会話を表示し、読み終わるまで待つ。
func show_lines(speaker: String, lines: Array) -> void:
	while _open:
		await closed
	if lines.is_empty():
		return
	_lines = lines.duplicate()
	_index = 0
	_speaker.text = speaker
	_open = true
	visible = true
	EventBus.push_modal(self)
	_show_current()
	await closed


func is_open() -> bool:
	return _open


func current_text() -> String:
	return _text.text if _open else ""


func current_speaker() -> String:
	return _speaker.text


## 次の行へ。最後の行なら閉じる。
func advance() -> void:
	if not _open:
		return
	_index += 1
	if _index >= _lines.size():
		close_dialogue()
	else:
		_show_current()


func close_dialogue() -> void:
	if not _open:
		return
	_open = false
	visible = false
	EventBus.pop_modal(self)
	closed.emit()


func _show_current() -> void:
	_text.text = str(_lines[_index])
	EventBus.log_line(_speaker.text, _text.text)
	line_shown.emit(_index, _text.text)


func _unhandled_input(event: InputEvent) -> void:
	if not _open:
		return
	if event.is_action_pressed("ui_cancel"):
		get_viewport().set_input_as_handled()
		close_dialogue()
	elif event.is_action_pressed("interact") or event.is_action_pressed("ui_accept"):
		get_viewport().set_input_as_handled()
		advance()


func _on_panel_input(event: InputEvent) -> void:
	if _open and event is InputEventMouseButton and event.pressed and event.button_index == MOUSE_BUTTON_LEFT:
		advance()
