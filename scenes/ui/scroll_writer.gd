extends Control
## 依頼の巻物を書く画面。ask() は確定した本文（キャンセルなら ""）を返す（await できる）。
## 本文は複数行の自由記述。前後の空白は削り、空欄は不可、上限は Items.PROMPT_MAX_LENGTH 文字。
## ここでは何も消費しない（消費は Items.write_request_scroll が、確定された後にまとめて行う）。
## Enter は改行。確定は「完成」ボタンか Ctrl+Enter、やめるのは Esc。LineEdit と同じく OS の IME に対応する。

signal finished(text: String)

const UIStyle := preload("res://scenes/ui/ui_style.gd")

var text_edit: TextEdit
var _error: Label
var _count: Label
var _cost: Label
var _open := false


func _ready() -> void:
	set_anchors_preset(Control.PRESET_FULL_RECT)
	mouse_filter = Control.MOUSE_FILTER_IGNORE
	var center := CenterContainer.new()
	center.set_anchors_preset(Control.PRESET_FULL_RECT)
	center.mouse_filter = Control.MOUSE_FILTER_IGNORE
	add_child(center)
	var p := UIStyle.panel(Color(0.99, 0.96, 0.88, 0.98), Color(0.6, 0.42, 0.28))
	p.custom_minimum_size = Vector2(720, 0)
	center.add_child(p)
	var v := VBoxContainer.new()
	v.add_theme_constant_override("separation", 10)
	p.add_child(v)
	v.add_child(UIStyle.label("依頼の巻物を書く", 28, Color(0.45, 0.28, 0.15), true))
	v.add_child(UIStyle.label("エージェントに頼みたい開発の内容を、自由に書いてください。1行目が巻物の題名になります。", 16, Color(0.4, 0.35, 0.3)))
	text_edit = TextEdit.new()
	text_edit.placeholder_text = "例：\nログイン画面のボタンを押しても反応しない原因を調べて、直してください。\nテストも足してください。"
	text_edit.wrap_mode = TextEdit.LINE_WRAPPING_BOUNDARY
	text_edit.add_theme_font_size_override("font_size", 20)
	text_edit.custom_minimum_size = Vector2(0, 260)
	text_edit.text_changed.connect(_on_text_changed)
	v.add_child(text_edit)
	_count = UIStyle.label("", 15, Color(0.5, 0.5, 0.6))
	_count.horizontal_alignment = HORIZONTAL_ALIGNMENT_RIGHT
	v.add_child(_count)
	_error = UIStyle.label("", 18, Color(0.85, 0.2, 0.25))
	_error.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	v.add_child(_error)
	_cost = UIStyle.label("", 16, Color(0.4, 0.35, 0.3))
	v.add_child(_cost)
	var h := HBoxContainer.new()
	h.alignment = BoxContainer.ALIGNMENT_END
	v.add_child(h)
	var cancel_btn := UIStyle.button("やめる (Esc)")
	cancel_btn.pressed.connect(cancel)
	h.add_child(cancel_btn)
	var ok_btn := UIStyle.button("完成 (Ctrl+Enter)")
	ok_btn.pressed.connect(func() -> void: submit_text(text_edit.text))
	h.add_child(ok_btn)
	visible = false


## 画面を開き、確定された本文を返す（キャンセルなら ""）。
func ask() -> String:
	text_edit.text = ""
	_error.text = ""
	_cost.text = "確定すると、白紙の巻物 1枚 と 筆と墨 1つ を使います（いま 白紙の巻物 %d枚・筆と墨 %d つ）。" % [GameState.item_count("blank_scroll"), GameState.item_count("brush_ink")]
	_on_text_changed()
	_open = true
	visible = true
	EventBus.push_modal(self)
	text_edit.call_deferred("grab_focus")
	var result: String = await finished
	return result


func is_open() -> bool:
	return _open


func get_error_text() -> String:
	return _error.text


## 本文を確定する。不正（空欄・長すぎ）なら理由を表示して false。
func submit_text(raw: String) -> bool:
	if not _open:
		return false
	var r := Items.validate_prompt(raw)
	if not r.ok:
		_error.text = str(r.error)
		text_edit.call_deferred("grab_focus")
		return false
	_close()
	finished.emit(str(r.prompt))
	return true


func cancel() -> void:
	if not _open:
		return
	_close()
	finished.emit("")


func _close() -> void:
	_open = false
	visible = false
	text_edit.release_focus()
	EventBus.pop_modal(self)


func _on_text_changed() -> void:
	var n := text_edit.text.length()
	_count.text = "%d / %d 文字" % [n, Items.PROMPT_MAX_LENGTH]
	_count.add_theme_color_override("font_color", Color(0.85, 0.2, 0.25) if n > Items.PROMPT_MAX_LENGTH else Color(0.5, 0.5, 0.6))
	if _error.text != "" and Items.validate_prompt(text_edit.text).ok:
		_error.text = ""


## Esc は TextEdit に食われる前に _input で拾う。Ctrl+Enter で確定。
func _input(event: InputEvent) -> void:
	if not _open:
		return
	if event.is_action_pressed("ui_cancel"):
		get_viewport().set_input_as_handled()
		cancel()
	elif event is InputEventKey and event.pressed and not event.echo \
			and (event.keycode == KEY_ENTER or event.keycode == KEY_KP_ENTER) and (event.ctrl_pressed or event.meta_pressed):
		get_viewport().set_input_as_handled()
		submit_text(text_edit.text)
