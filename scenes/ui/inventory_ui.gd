extends Control
## 所持品（I キー）。重ねて持つ道具は数で、巻物は1枚ずつ（題名つき）並べる。
## 選ぶと右に説明が出る。依頼の巻物は本文まで読める。道具には「使う」ボタン：
##   帰還の巻物  → 画面を閉じて、自宅1階（玄関の内側）へ移動する
##   白紙の巻物  → 筆と墨があれば「依頼の巻物を書く」画面を開く（無ければ理由を出す）
## 巻物（個体）は item_id で見分けるだけなので、後のフェーズの「完成した巻物（task_id つき）」も同じ一覧に並ぶ。

signal opened
signal inventory_closed

const UIStyle := preload("res://scenes/ui/ui_style.gd")

var selected_key := ""

var _open := false
var _gold: Label
var _list: VBoxContainer
var _name: Label
var _desc: Label
var _body: TextEdit
var _use_btn: Button
var _message: Label
var _buttons: Dictionary = {}   # key -> Button
var _entries: Dictionary = {}   # key -> entry
var _using := false


func _ready() -> void:
	set_anchors_preset(Control.PRESET_FULL_RECT)
	mouse_filter = Control.MOUSE_FILTER_IGNORE
	var center := CenterContainer.new()
	center.set_anchors_preset(Control.PRESET_FULL_RECT)
	center.mouse_filter = Control.MOUSE_FILTER_IGNORE
	add_child(center)
	var p := UIStyle.panel(Color(0.99, 0.96, 0.9, 0.98), Color(0.6, 0.42, 0.28))
	p.custom_minimum_size = Vector2(880, 0)
	center.add_child(p)
	var v := VBoxContainer.new()
	v.add_theme_constant_override("separation", 10)
	p.add_child(v)
	var head := HBoxContainer.new()
	v.add_child(head)
	var title := UIStyle.label("所持品", 28, Color(0.45, 0.28, 0.15), true)
	title.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	head.add_child(title)
	_gold = UIStyle.label("", 22, Color(0.75, 0.55, 0.05), true)
	head.add_child(_gold)
	var close_btn := UIStyle.button("閉じる (I / Esc)")
	close_btn.pressed.connect(close_inventory)
	head.add_child(close_btn)

	var body := HBoxContainer.new()
	body.add_theme_constant_override("separation", 14)
	v.add_child(body)
	var scroll := ScrollContainer.new()
	scroll.custom_minimum_size = Vector2(360, 380)
	scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	body.add_child(scroll)
	_list = VBoxContainer.new()
	_list.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_list.add_theme_constant_override("separation", 6)
	scroll.add_child(_list)

	var detail := VBoxContainer.new()
	detail.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	detail.add_theme_constant_override("separation", 8)
	body.add_child(detail)
	_name = UIStyle.label("", 24, Color(0.25, 0.18, 0.12), true)
	_name.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	detail.add_child(_name)
	_desc = UIStyle.label("", 17)
	_desc.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	detail.add_child(_desc)
	_body = TextEdit.new()
	_body.editable = false
	_body.wrap_mode = TextEdit.LINE_WRAPPING_BOUNDARY
	_body.add_theme_font_size_override("font_size", 18)
	_body.size_flags_vertical = Control.SIZE_EXPAND_FILL
	_body.custom_minimum_size = Vector2(0, 190)
	_body.visible = false
	detail.add_child(_body)
	_use_btn = UIStyle.button("使う")
	_use_btn.custom_minimum_size = Vector2(140, 46)
	_use_btn.pressed.connect(func() -> void: use_selected())
	detail.add_child(_use_btn)

	_message = UIStyle.label("", 18, Color(0.85, 0.2, 0.25))
	_message.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_message.custom_minimum_size = Vector2(0, 28)
	v.add_child(_message)
	visible = false
	GameState.inventory_changed.connect(_on_inventory_changed)
	GameState.stats_changed.connect(_refresh_gold)


## 今、所持品を開いてよいか（会話・ほかの画面・エリア移動の最中は開かない）。
func can_open_now() -> bool:
	return not _open and not EventBus.is_modal_open() and not SceneRouter.busy and SceneRouter.get_player() != null


func open() -> void:
	if _open:
		return
	_message.text = ""
	_open = true
	visible = true
	EventBus.push_modal(self)
	_rebuild()
	opened.emit()


func is_open() -> bool:
	return _open


func close_inventory() -> void:
	if not _open:
		return
	_open = false
	visible = false
	EventBus.pop_modal(self)
	inventory_closed.emit()


## 並んでいる項目のキー（"stack:<item_id>" か "scroll:<id>"）。
func get_row_keys() -> Array:
	return _buttons.keys()


func get_row_text(key: String) -> String:
	return _buttons[key].text if _buttons.has(key) else ""


func select(key: String) -> void:
	if not _entries.has(key):
		return
	selected_key = key
	var e: Dictionary = _entries[key]
	_name.text = _title_of(e)
	_desc.text = str(e.description) + (_scroll_meta(e.scroll) if e.has("scroll") else "")
	_body.visible = e.has("scroll")
	_body.text = _scroll_body(e.scroll) if e.has("scroll") else ""
	_use_btn.visible = bool(e.usable)
	_use_btn.text = "レビューする" if str(e.item_id) == "result_scroll" else "使う"
	for k in _buttons:
		(_buttons[k] as Button).button_pressed = (k == key)


func get_detail_text() -> String:
	return "%s\n%s\n%s" % [_name.text, _desc.text, _body.text]


func get_message() -> String:
	return _message.text


func get_gold_text() -> String:
	return _gold.text


## 選んでいる道具を使う（「使う」ボタンと同じ）。使った結果を返す。
func use_selected() -> Dictionary:
	if _using or not _entries.has(selected_key):
		return {"ok": false, "reason": "使うものを選んでください。"}
	var e: Dictionary = _entries[selected_key]
	if not bool(e.usable):
		_message.text = "これは使えません。"
		return {"ok": false, "reason": "これは使えません。"}
	if str(e.item_id) == "result_scroll":
		# 完成した巻物：所持品を閉じてレビュー画面を開く
		var tid := str((e.scroll as Dictionary).get("task_id", ""))
		close_inventory()
		var cui: Node = get_tree().get_first_node_in_group("ui_root").commission
		if not cui.open_review(tid):
			open()
			_message.text = "この巻物は、もうレビューできません。"
		return {"ok": true}
	_using = true
	var item_id := str(e.item_id)
	# メニューの上からは使えないので、先に閉じてから使う。
	close_inventory()
	var r: Dictionary = await Items.use_stack(item_id, get_tree().get_first_node_in_group("ui_root"))
	_using = false
	# 家へ戻ったときは閉じたまま。巻物を書いた・やめた・使えなかったときは所持品に戻る。
	if not (r.get("ok", false) and str(Items.get_def(item_id).get("use", "")) == "return_home"):
		open()
		if r.get("ok", false):
			_message.text = "依頼の巻物ができました。"
			_message.add_theme_color_override("font_color", Color(0.3, 0.45, 0.3))
			var s: Dictionary = r.get("scroll", {})
			if s.has("id"):
				select("scroll:" + str(s.id))
		elif str(r.get("reason", "")) != "":
			_message.text = str(r.reason)
			_message.add_theme_color_override("font_color", Color(0.85, 0.2, 0.25))
	return r


func _on_inventory_changed() -> void:
	if _open:
		_rebuild()


func _refresh_gold() -> void:
	if _gold != null:
		_gold.text = "所持金 %d G" % GameState.gold


func _rebuild() -> void:
	_refresh_gold()
	var keep := selected_key
	for c in _list.get_children():
		c.queue_free()
	_buttons.clear()
	_entries.clear()
	var entries := Items.entries()
	if entries.is_empty():
		_list.add_child(UIStyle.label("何も持っていません。", 18, Color(0.5, 0.5, 0.55)))
	for e in entries:
		var key := str(e.key)
		_entries[key] = e
		var b := UIStyle.button(_row_text(e), 19)
		b.toggle_mode = true
		b.alignment = HORIZONTAL_ALIGNMENT_LEFT
		b.custom_minimum_size = Vector2(0, 44)
		b.pressed.connect(select.bind(key))
		_list.add_child(b)
		_buttons[key] = b
	if _entries.has(keep):
		select(keep)
	elif not _entries.is_empty():
		select(_entries.keys()[0])
	else:
		selected_key = ""
		_name.text = ""
		_desc.text = "道具屋で筆と墨や巻物が買えます。"
		_body.visible = false
		_use_btn.visible = false


static func _row_text(e: Dictionary) -> String:
	if e.has("scroll"):
		return str(e.name)
	return "%s ×%d" % [e.name, int(e.count)]


static func _title_of(e: Dictionary) -> String:
	return str(e.name) if e.has("scroll") else "%s（%d 個）" % [e.name, int(e.count)]


static func _scroll_body(s: Dictionary) -> String:
	return str(s.get("prompt", ""))


## 巻物の付帯情報（作成日時、結びついたタスク）。
static func _scroll_meta(s: Dictionary) -> String:
	var out := ""
	if s.has("created_at"):
		var t := int(s.created_at) + int(Time.get_time_zone_from_system().get("bias", 0)) * 60
		out += "\n作成：" + Time.get_datetime_string_from_unix_time(t, true)
	if str(s.get("task_id", "")) != "":
		out += "\ntask_id：" + str(s.task_id)
	return out


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("inventory"):
		if _open:
			get_viewport().set_input_as_handled()
			close_inventory()
		elif can_open_now():
			get_viewport().set_input_as_handled()
			open()
	elif _open and event.is_action_pressed("ui_cancel"):
		get_viewport().set_input_as_handled()
		close_inventory()
