extends Control
## 道具屋の画面。品ぞろえ（Items.shop_stock）を並べ、所持金と所持数を見せて、1つずつ買う。
## 買えないときはボタンを押すと理由を出す（お金が足りない・持てる数の上限）。

signal opened
signal shop_closed

const UIStyle := preload("res://scenes/ui/ui_style.gd")

var _open := false
var _gold: Label
var _message: Label
var _title: Label
var _list: VBoxContainer
var _rows: Dictionary = {}   # item_id -> {owned: Label, price: Label, button: Button}


func _ready() -> void:
	set_anchors_preset(Control.PRESET_FULL_RECT)
	mouse_filter = Control.MOUSE_FILTER_IGNORE
	var center := CenterContainer.new()
	center.set_anchors_preset(Control.PRESET_FULL_RECT)
	center.mouse_filter = Control.MOUSE_FILTER_IGNORE
	add_child(center)
	var p := UIStyle.panel(Color(0.99, 0.96, 0.9, 0.98), Color(0.6, 0.42, 0.28))
	p.custom_minimum_size = Vector2(700, 0)
	center.add_child(p)
	var v := VBoxContainer.new()
	v.add_theme_constant_override("separation", 10)
	p.add_child(v)
	var head := HBoxContainer.new()
	v.add_child(head)
	_title = UIStyle.label("", 28, Color(0.45, 0.28, 0.15), true)
	_title.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	head.add_child(_title)
	_gold = UIStyle.label("", 22, Color(0.75, 0.55, 0.05), true)
	head.add_child(_gold)
	var close_btn := UIStyle.button("閉じる (Esc)")
	close_btn.pressed.connect(close_shop)
	head.add_child(close_btn)
	_list = VBoxContainer.new()
	_list.add_theme_constant_override("separation", 8)
	v.add_child(_list)
	_message = UIStyle.label("", 18, Color(0.85, 0.2, 0.25))
	_message.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_message.custom_minimum_size = Vector2(0, 28)
	v.add_child(_message)
	visible = false
	GameState.stats_changed.connect(_refresh)
	GameState.inventory_changed.connect(_refresh)


func open() -> void:
	if _open:
		return
	_title.text = "%s ― 店主：%s" % [Items.shop_name, Items.keeper_name]
	_build_rows()
	_set_message("いらっしゃい。ほしいものを選んでね。", false)
	_open = true
	visible = true
	EventBus.push_modal(self)
	_refresh()
	opened.emit()


func is_open() -> bool:
	return _open


func close_shop() -> void:
	if not _open:
		return
	_open = false
	visible = false
	EventBus.pop_modal(self)
	shop_closed.emit()


## 並んでいる品の item_id。
func get_listed_item_ids() -> Array:
	return _rows.keys()


func get_message() -> String:
	return _message.text


func get_gold_text() -> String:
	return _gold.text


## 画面に出ている「持っている数」の表示（テスト用）。
func get_owned_text(item_id: String) -> String:
	return _rows[item_id].owned.text if _rows.has(item_id) else ""


## 1つ買う（買うボタンと同じ処理）。結果の理由を画面に出す。
func buy(item_id: String) -> Dictionary:
	var r := Items.buy(item_id)
	if r.ok:
		_set_message("%sを買いました（%d G）。" % [Items.item_name(item_id), int(r.price)], false)
	else:
		_set_message(str(r.reason), true)
	_refresh()
	return r


func _build_rows() -> void:
	for c in _list.get_children():
		c.queue_free()
	_rows.clear()
	for item_id in Items.shop_stock:
		var row := UIStyle.panel(Color(1, 1, 1, 0.9), Color(0.8, 0.7, 0.55))
		_list.add_child(row)
		var h := HBoxContainer.new()
		h.add_theme_constant_override("separation", 14)
		row.add_child(h)
		var info := VBoxContainer.new()
		info.size_flags_horizontal = Control.SIZE_EXPAND_FILL
		h.add_child(info)
		info.add_child(UIStyle.label(Items.item_name(item_id), 22, Color(0.25, 0.18, 0.12), true))
		var desc := UIStyle.label(str(Items.get_def(item_id).get("description", "")), 16)
		desc.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
		info.add_child(desc)
		var owned := UIStyle.label("", 16, Color(0.3, 0.45, 0.7))
		info.add_child(owned)
		var price := UIStyle.label("%d G" % Items.price_of(item_id), 24, Color(0.75, 0.55, 0.05), true)
		price.custom_minimum_size = Vector2(90, 0)
		price.horizontal_alignment = HORIZONTAL_ALIGNMENT_RIGHT
		h.add_child(price)
		var btn := UIStyle.button("買う")
		btn.custom_minimum_size = Vector2(110, 48)
		btn.size_flags_vertical = Control.SIZE_SHRINK_CENTER
		btn.pressed.connect(func() -> void: buy(item_id))
		h.add_child(btn)
		_rows[item_id] = {"owned": owned, "price": price, "button": btn}


func _refresh() -> void:
	if _gold == null:
		return
	_gold.text = "所持金 %d G" % GameState.gold
	for item_id in _rows:
		var r: Dictionary = _rows[item_id]
		r.owned.text = "持っている数：%d" % GameState.item_count(item_id)
		var can_afford := GameState.gold >= Items.price_of(item_id)
		r.price.add_theme_color_override("font_color", Color(0.75, 0.55, 0.05) if can_afford else Color(0.6, 0.6, 0.65))


func _set_message(text: String, is_error: bool) -> void:
	_message.text = text
	_message.add_theme_color_override("font_color", Color(0.85, 0.2, 0.25) if is_error else Color(0.3, 0.45, 0.3))


func _unhandled_input(event: InputEvent) -> void:
	if _open and event.is_action_pressed("ui_cancel"):
		get_viewport().set_input_as_handled()
		close_shop()
