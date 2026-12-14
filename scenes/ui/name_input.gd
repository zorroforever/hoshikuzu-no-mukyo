extends Control
## 名前入力。ask() は決定した名前（キャンセルなら ""）を返す（await できる）。
## 前後の空白を削り、1〜12文字。空や長すぎるときは理由を表示して受け付けない。
## LineEdit は OS の IME（日本語入力）にそのまま対応する。

signal finished(player_name: String)

const UIStyle := preload("res://scenes/ui/ui_style.gd")

var line_edit: LineEdit
var _error: Label
var _prompt: Label
var _count: Label
var _open := false


func _ready() -> void:
	set_anchors_preset(Control.PRESET_FULL_RECT)
	mouse_filter = Control.MOUSE_FILTER_IGNORE
	var center := CenterContainer.new()
	center.set_anchors_preset(Control.PRESET_FULL_RECT)
	center.mouse_filter = Control.MOUSE_FILTER_IGNORE
	add_child(center)
	var p := UIStyle.panel(Color(1, 1, 1, 0.97))
	p.custom_minimum_size = Vector2(520, 0)
	center.add_child(p)
	var v := VBoxContainer.new()
	v.add_theme_constant_override("separation", 10)
	p.add_child(v)
	v.add_child(UIStyle.label("なまえを教えてね", 26, Color(0.45, 0.3, 0.75), true))
	_prompt = UIStyle.label("", 18)
	v.add_child(_prompt)
	line_edit = LineEdit.new()
	line_edit.placeholder_text = "例：ミナ"
	line_edit.add_theme_font_size_override("font_size", 26)
	line_edit.custom_minimum_size = Vector2(0, 48)
	line_edit.text_submitted.connect(func(t: String) -> void: submit_text(t))
	line_edit.text_changed.connect(_on_text_changed)
	v.add_child(line_edit)
	_count = UIStyle.label("0 / %d" % GameState.NAME_MAX_LENGTH, 15, Color(0.5, 0.5, 0.6))
	_count.horizontal_alignment = HORIZONTAL_ALIGNMENT_RIGHT
	v.add_child(_count)
	_error = UIStyle.label("", 18, Color(0.85, 0.2, 0.25))
	_error.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	v.add_child(_error)
	var h := HBoxContainer.new()
	h.alignment = BoxContainer.ALIGNMENT_END
	v.add_child(h)
	var cancel_btn := UIStyle.button("やめる (Esc)")
	cancel_btn.pressed.connect(cancel)
	h.add_child(cancel_btn)
	var ok_btn := UIStyle.button("決定 (Enter)")
	ok_btn.pressed.connect(func() -> void: submit_text(line_edit.text))
	h.add_child(ok_btn)
	visible = false


## 名前入力を開き、決定された名前を返す（キャンセルなら ""）。
func ask(prompt := "") -> String:
	_prompt.text = prompt
	line_edit.text = ""
	_error.text = ""
	_on_text_changed("")
	_open = true
	visible = true
	EventBus.push_modal(self)
	line_edit.call_deferred("grab_focus")
	var result: String = await finished
	return result


func is_open() -> bool:
	return _open


func get_error_text() -> String:
	return _error.text


## 入力を確定する。不正なら理由を表示して false。
func submit_text(text: String) -> bool:
	if not _open:
		return false
	var r := GameState.validate_name(text)
	if not r.ok:
		_error.text = r.error
		line_edit.call_deferred("grab_focus")
		return false
	_close()
	finished.emit(r.name)
	return true


func cancel() -> void:
	if not _open:
		return
	_close()
	finished.emit("")


func _close() -> void:
	_open = false
	visible = false
	line_edit.release_focus()
	EventBus.pop_modal(self)


func _on_text_changed(t: String) -> void:
	var n: int = str(GameState.validate_name(t).name).length()
	_count.text = "%d / %d" % [n, GameState.NAME_MAX_LENGTH]
	_count.add_theme_color_override("font_color", Color(0.85, 0.2, 0.25) if n > GameState.NAME_MAX_LENGTH else Color(0.5, 0.5, 0.6))
	if _error.text != "" and GameState.validate_name(t).ok:
		_error.text = ""


## Esc は LineEdit に食われる前に _input で拾う。
func _input(event: InputEvent) -> void:
	if _open and event.is_action_pressed("ui_cancel"):
		get_viewport().set_input_as_handled()
		cancel()
