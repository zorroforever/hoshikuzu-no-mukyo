extends Control
## 掲示板（フェーズ2-6）。募集は3タイプ：捜索（会っていないヒロインごと）・開発の委託・流れ星。
## 受注しても掲示板は開いたまま（続けて受けられる）。同時に受けられるのは10件まで。
## 受注中・履歴の確認と破棄は、クエスト画面（J キー）でする。

signal opened
signal board_closed

const UIStyle := preload("res://scenes/ui/ui_style.gd")

var _open := false
var _list: VBoxContainer
var _hub_line: Label
var _count_line: Label
var _message: Label
var _rows: Dictionary = {}   # offer_id -> {status: Label, button: Button}


func _ready() -> void:
	set_anchors_preset(Control.PRESET_FULL_RECT)
	mouse_filter = Control.MOUSE_FILTER_IGNORE
	var center := CenterContainer.new()
	center.set_anchors_preset(Control.PRESET_FULL_RECT)
	center.mouse_filter = Control.MOUSE_FILTER_IGNORE
	add_child(center)
	var p := UIStyle.panel(Color(0.99, 0.96, 0.9, 0.98), Color(0.6, 0.42, 0.28))
	p.custom_minimum_size = Vector2(760, 0)
	center.add_child(p)
	var v := VBoxContainer.new()
	v.add_theme_constant_override("separation", 10)
	p.add_child(v)
	var head := HBoxContainer.new()
	v.add_child(head)
	var title := UIStyle.label("公共掲示板 ― 依頼一覧", 28, Color(0.45, 0.28, 0.15), true)
	title.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	head.add_child(title)
	var close_btn := UIStyle.button("閉じる (Esc)")
	close_btn.pressed.connect(close_board)
	head.add_child(close_btn)
	_count_line = UIStyle.label("", 18, Color(0.45, 0.28, 0.15), true)
	v.add_child(_count_line)
	_hub_line = UIStyle.label(HubClient.status_text(), 15, Color(0.4, 0.4, 0.5))
	v.add_child(_hub_line)
	var scroll := ScrollContainer.new()
	scroll.custom_minimum_size = Vector2(0, 400)
	scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	v.add_child(scroll)
	_list = VBoxContainer.new()
	_list.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_list.add_theme_constant_override("separation", 10)
	scroll.add_child(_list)
	_message = UIStyle.label("", 18, Color(0.85, 0.2, 0.25))
	_message.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_message.custom_minimum_size = Vector2(0, 28)
	v.add_child(_message)
	visible = false
	QuestManager.quests_changed.connect(func() -> void:
		if _open:
			_build_rows())
	NpcDirector.heroine_met.connect(func(_id: String) -> void:
		if _open:
			_build_rows())
	HubClient.state_changed.connect(func(_s: int) -> void:
		if _hub_line != null:
			_hub_line.text = HubClient.status_text())


func open() -> void:
	_message.text = ""
	_build_rows()
	if not _open:
		_open = true
		visible = true
		EventBus.push_modal(self)
	opened.emit()


func is_open() -> bool:
	return _open


func close_board() -> void:
	if not _open:
		return
	_open = false
	visible = false
	EventBus.pop_modal(self)
	board_closed.emit()


## 掲示板に並んでいる募集の id（"search:<ヒロイン>" / "commission" / "star"）。
func get_listed_quest_ids() -> Array:
	return _rows.keys()


func get_message() -> String:
	return _message.text


func get_count_text() -> String:
	return _count_line.text


## 受注する。受注できたら true（掲示板は開いたまま）。できなければ理由を画面に出す。
func accept(offer_id: String) -> bool:
	var reason := QuestManager.can_accept_offer(offer_id)
	if reason != "":
		_message.text = reason
		return false
	_message.text = ""
	return QuestManager.accept_offer(offer_id) != ""


func _build_rows() -> void:
	for c in _list.get_children():
		c.queue_free()
	_rows.clear()
	_count_line.text = "受注中 %d / %d 件" % [QuestManager.active_count(), QuestManager.max_active]
	for o in QuestManager.get_offers():
		var oid := str(o.offer_id)
		var row := UIStyle.panel(Color(1, 1, 1, 0.9), Color(0.8, 0.7, 0.55))
		_list.add_child(row)
		var h := HBoxContainer.new()
		h.add_theme_constant_override("separation", 14)
		row.add_child(h)
		var info := VBoxContainer.new()
		info.size_flags_horizontal = Control.SIZE_EXPAND_FILL
		h.add_child(info)
		info.add_child(UIStyle.label("【%s】%s" % [QuestManager.type_label(str(o.type)), o.title], 22, Color(0.25, 0.18, 0.12), true))
		var desc := UIStyle.label(str(o.description), 17)
		desc.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
		info.add_child(desc)
		if str(o.hint) != "":
			var hint := UIStyle.label(str(o.hint), 16, Color(0.3, 0.45, 0.7))
			hint.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
			info.add_child(hint)
		info.add_child(UIStyle.label("報酬：" + QuestManager.reward_text({"type": o.type, "rewards": o.rewards}), 17, Color(0.6, 0.4, 0.1)))
		var status := UIStyle.label("", 16, Color(0.3, 0.45, 0.7))
		info.add_child(status)
		var btn := UIStyle.button("受注する")
		btn.custom_minimum_size = Vector2(130, 48)
		btn.size_flags_vertical = Control.SIZE_SHRINK_CENTER
		btn.pressed.connect(accept.bind(oid))
		h.add_child(btn)
		_rows[oid] = {"status": status, "button": btn}
		if bool(o.accepted):
			status.text = "受注中"
			btn.disabled = true


func _unhandled_input(event: InputEvent) -> void:
	if _open and event.is_action_pressed("ui_cancel"):
		get_viewport().set_input_as_handled()
		close_board()
