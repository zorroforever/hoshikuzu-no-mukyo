extends Control
## クエスト画面（J キー）：「進行中」と「履歴」の2タブ。
## 行には種類・題名・状態・受けた日時・終わった日時・報酬を出す。選ぶと右に詳細が出て、
## 開発の委託なら対話ログ（時刻・話者・種類・本文）を全部読める。進行中のものは確認のうえ破棄できる。
## ログの中身が入るのは後のフェーズ。ここでは保存と表示の仕組みまで。

signal opened
signal log_closed

const UIStyle := preload("res://scenes/ui/ui_style.gd")
const TAB_ACTIVE := "active"
const TAB_HISTORY := "history"

var tab := TAB_ACTIVE
var selected_id := ""

var _open := false
var _tab_buttons: Dictionary = {}
var _list: VBoxContainer
var _title: Label
var _info: Label
var _log: TextEdit
var _abandon_btn: Button
var _confirm_box: HBoxContainer
var _confirm_label: Label
var _message: Label
var _count: Label
var _buttons: Dictionary = {}   # quest_id -> Button
var _confirming := ""


func _ready() -> void:
	set_anchors_preset(Control.PRESET_FULL_RECT)
	mouse_filter = Control.MOUSE_FILTER_IGNORE
	var center := CenterContainer.new()
	center.set_anchors_preset(Control.PRESET_FULL_RECT)
	center.mouse_filter = Control.MOUSE_FILTER_IGNORE
	add_child(center)
	var p := UIStyle.panel(Color(0.99, 0.96, 0.9, 0.98), Color(0.6, 0.42, 0.28))
	p.custom_minimum_size = Vector2(980, 0)
	center.add_child(p)
	var v := VBoxContainer.new()
	v.add_theme_constant_override("separation", 10)
	p.add_child(v)
	var head := HBoxContainer.new()
	head.add_theme_constant_override("separation", 10)
	v.add_child(head)
	var title := UIStyle.label("クエスト", 28, Color(0.45, 0.28, 0.15), true)
	title.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	head.add_child(title)
	for t in [[TAB_ACTIVE, "進行中"], [TAB_HISTORY, "履歴"]]:
		var b := UIStyle.button(str(t[1]))
		b.toggle_mode = true
		b.custom_minimum_size = Vector2(110, 0)
		b.pressed.connect(show_tab.bind(str(t[0])))
		head.add_child(b)
		_tab_buttons[str(t[0])] = b
	var close_btn := UIStyle.button("閉じる (J / Esc)")
	close_btn.pressed.connect(close_log)
	head.add_child(close_btn)
	_count = UIStyle.label("", 17, Color(0.45, 0.28, 0.15))
	v.add_child(_count)

	var body := HBoxContainer.new()
	body.add_theme_constant_override("separation", 14)
	v.add_child(body)
	var scroll := ScrollContainer.new()
	scroll.custom_minimum_size = Vector2(400, 400)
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
	_title = UIStyle.label("", 24, Color(0.25, 0.18, 0.12), true)
	_title.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	detail.add_child(_title)
	_info = UIStyle.label("", 17)
	_info.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	detail.add_child(_info)
	_log = TextEdit.new()
	_log.editable = false
	_log.wrap_mode = TextEdit.LINE_WRAPPING_BOUNDARY
	_log.add_theme_font_size_override("font_size", 16)
	_log.size_flags_vertical = Control.SIZE_EXPAND_FILL
	_log.custom_minimum_size = Vector2(0, 210)
	_log.visible = false
	detail.add_child(_log)
	_abandon_btn = UIStyle.button("このクエストを破棄する")
	_abandon_btn.custom_minimum_size = Vector2(220, 46)
	_abandon_btn.pressed.connect(func() -> void: request_abandon())
	detail.add_child(_abandon_btn)
	_confirm_box = HBoxContainer.new()
	_confirm_box.add_theme_constant_override("separation", 10)
	_confirm_label = UIStyle.label("", 17, Color(0.85, 0.2, 0.25), true)
	_confirm_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_confirm_label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_confirm_box.add_child(_confirm_label)
	var yes := UIStyle.button("破棄する")
	yes.pressed.connect(func() -> void: confirm_abandon())
	_confirm_box.add_child(yes)
	var no := UIStyle.button("やめる")
	no.pressed.connect(func() -> void: cancel_abandon())
	_confirm_box.add_child(no)
	_confirm_box.visible = false
	detail.add_child(_confirm_box)

	_message = UIStyle.label("", 18, Color(0.3, 0.45, 0.3))
	_message.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_message.custom_minimum_size = Vector2(0, 28)
	v.add_child(_message)
	visible = false
	QuestManager.quests_changed.connect(func() -> void:
		if _open:
			_rebuild())
	Commission.log_changed.connect(func(_t: String) -> void:
		if _open and selected_id != "":
			_show_detail())
	Commission.task_changed.connect(func(_t: String) -> void:
		if _open:
			_rebuild())


## 今、開いてよいか（会話・ほかの画面・エリア移動の最中は開かない）。
func can_open_now() -> bool:
	return not _open and not EventBus.is_modal_open() and not SceneRouter.busy and SceneRouter.get_player() != null


func open(start_tab := "") -> void:
	if start_tab != "":
		tab = start_tab
	if _open:
		_rebuild()
		return
	_message.text = ""
	_open = true
	visible = true
	EventBus.push_modal(self)
	_rebuild()
	opened.emit()


func is_open() -> bool:
	return _open


func close_log() -> void:
	if not _open:
		return
	_confirming = ""
	_open = false
	visible = false
	EventBus.pop_modal(self)
	log_closed.emit()


func show_tab(t: String) -> void:
	if t != TAB_ACTIVE and t != TAB_HISTORY:
		return
	tab = t
	selected_id = ""
	_confirming = ""
	_rebuild()


## いま並んでいるクエストの id（上から）。
func row_ids() -> Array:
	return _buttons.keys()


func get_row_text(quest_id: String) -> String:
	return _buttons[quest_id].text if _buttons.has(quest_id) else ""


func select(quest_id: String) -> void:
	if not _buttons.has(quest_id):
		return
	selected_id = quest_id
	_confirming = ""
	var tid := str(QuestManager.get_instance(quest_id).get("task_id", ""))
	if tid != "":
		Commission.request_history(tid)   # 全文を Hub から取り寄せる
	_show_detail()


## 選んでいるクエストの詳細（題名・状態・時刻・報酬・ログ）。
func get_detail_text() -> String:
	return "%s\n%s\n%s" % [_title.text, _info.text, _log.text]


## 対話ログの表示行（時刻 話者 種類 本文）。委託のみ。
func detail_lines() -> Array:
	return Array(_log.text.split("\n", false)) if _log.visible else []


func get_message() -> String:
	return _message.text


func get_count_text() -> String:
	return _count.text


func is_confirming() -> bool:
	return _confirming != ""


func can_abandon() -> bool:
	return tab == TAB_ACTIVE and selected_id != ""


## 破棄の確認を出す。
func request_abandon() -> bool:
	if not can_abandon():
		return false
	var q := QuestManager.get_instance(selected_id)
	if q.is_empty():
		return false
	_confirming = selected_id
	var extra := "作業中のタスクも取り消します。" if str(q.get("task_id", "")) != "" else ""
	_confirm_label.text = "「%s」を破棄しますか？%s" % [q.title, extra]
	_confirm_box.visible = true
	_abandon_btn.visible = false
	return true


## 確認に答えて破棄する。
func confirm_abandon() -> bool:
	if _confirming == "":
		return false
	var qid := _confirming
	_confirming = ""
	var ok := QuestManager.abandon(qid)
	selected_id = ""
	_message.text = "破棄しました。" if ok else "破棄できませんでした。"
	_rebuild()
	return ok


func cancel_abandon() -> void:
	_confirming = ""
	_confirm_box.visible = false
	_abandon_btn.visible = can_abandon()


func _rebuild() -> void:
	for t in _tab_buttons:
		(_tab_buttons[t] as Button).button_pressed = (t == tab)
	for c in _list.get_children():
		c.queue_free()
	_buttons.clear()
	var items: Array = []
	if tab == TAB_ACTIVE:
		items = QuestManager.get_active_quests().duplicate()
		_count.text = "受注中 %d / %d 件" % [items.size(), QuestManager.max_active]
	else:
		items = QuestManager.get_history().duplicate()
		items.reverse()   # 新しい順
		_count.text = "履歴 %d 件（最新 %d 件まで残ります）" % [items.size(), QuestManager.history_max]
	if items.is_empty():
		_list.add_child(UIStyle.label("受注中のクエストはありません。掲示板で受けましょう。" if tab == TAB_ACTIVE else "履歴はまだありません。", 18, Color(0.5, 0.5, 0.55)))
	for q in items:
		var qid := str(q.id)
		var b := UIStyle.button(_row_text(q), 17)
		b.toggle_mode = true
		b.alignment = HORIZONTAL_ALIGNMENT_LEFT
		b.custom_minimum_size = Vector2(0, 62)
		b.pressed.connect(select.bind(qid))
		_list.add_child(b)
		_buttons[qid] = b
	if not _buttons.has(selected_id):
		selected_id = ""
	_confirm_box.visible = false
	_show_detail()


func _show_detail() -> void:
	for k in _buttons:
		(_buttons[k] as Button).button_pressed = (k == selected_id)
	if selected_id == "":
		_title.text = ""
		_info.text = "左の一覧から選ぶと、詳しい内容が出ます。"
		_log.visible = false
		_log.text = ""
		_abandon_btn.visible = false
		_confirm_box.visible = _confirming != ""
		return
	var q := QuestManager.get_instance(selected_id)
	_title.text = "【%s】%s" % [QuestManager.type_label(str(q.type)), q.title]
	_info.text = _info_text(q)
	var is_commission := str(q.type) == QuestManager.TYPE_COMMISSION
	_log.visible = is_commission
	_log.text = _log_text(q) if is_commission else ""
	_abandon_btn.visible = tab == TAB_ACTIVE and _confirming == ""
	_confirm_box.visible = _confirming != ""


func _row_text(q: Dictionary) -> String:
	var s := "【%s】%s　%s\n受注 %s" % [QuestManager.type_label(str(q.type)), q.title, QuestManager.state_label(q), QuestManager.format_time(int(q.get("accepted_at", 0)))]
	if tab == TAB_HISTORY:
		s += "　終了 %s" % QuestManager.format_time(int(q.get("finished_at", 0)))
	return s


static func _info_text(q: Dictionary) -> String:
	var out := "状態：%s\n受けた日時：%s\n終わった日時：%s\n報酬：%s" % [
		QuestManager.state_label(q), QuestManager.format_time(int(q.get("accepted_at", 0))),
		QuestManager.format_time(int(q.get("finished_at", 0))), QuestManager.reward_text(q)]
	if str(q.get("type", "")) == QuestManager.TYPE_COMMISSION:
		var task_id := str(q.get("task_id", ""))
		out += "\n担当：%s\ntask_id：%s" % [str(q.get("heroine", "")) if str(q.get("heroine", "")) != "" else "（まだ）", task_id if task_id != "" else "（巻物待ち）"]
		if int(q.get("tokens", -1)) >= 0:
			out += "\n消費トークン：%d" % int(q.tokens)
		out += "\n\n― 対話ログ ―"
	return out


static func _log_text(q: Dictionary) -> String:
	var lines: Array[String] = []
	for e in Commission.display_log(q):
		lines.append("%s　%s　[%s]　%s" % [QuestManager.format_time(int(e.get("t", 0))), e.get("who", ""), e.get("kind", ""), e.get("text", "")])
	return "\n".join(lines) if not lines.is_empty() else "（まだ記録がありません）"


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("quest_log"):
		if _open:
			get_viewport().set_input_as_handled()
			close_log()
		elif can_open_now():
			get_viewport().set_input_as_handled()
			open()
	elif _open and event.is_action_pressed("ui_cancel"):
		get_viewport().set_input_as_handled()
		if _confirming != "":
			cancel_abandon()
		else:
			close_log()
