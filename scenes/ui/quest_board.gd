extends Control
## 掲示板のクエスト一覧。タイトル・説明・報酬・担当を表示し、受注・中止できる。

signal opened
signal board_closed

const UIStyle := preload("res://scenes/ui/ui_style.gd")

var _open := false
var _list: VBoxContainer
var _hub_line: Label
var _rows: Dictionary = {}   # quest_id -> {status: Label, button: Button, bar: ProgressBar}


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
	_hub_line = UIStyle.label(HubClient.status_text(), 15, Color(0.4, 0.4, 0.5))
	v.add_child(_hub_line)
	var scroll := ScrollContainer.new()
	scroll.custom_minimum_size = Vector2(0, 430)
	scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	v.add_child(scroll)
	_list = VBoxContainer.new()
	_list.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_list.add_theme_constant_override("separation", 10)
	scroll.add_child(_list)
	visible = false
	QuestManager.quest_started.connect(func(_q: String, _t: String) -> void: _refresh())
	QuestManager.quest_progress.connect(func(_q: String, _p: float, _s: String) -> void: _refresh())
	QuestManager.quest_finished.connect(func(_q: String, _s: String, _m: String, _r: Dictionary) -> void: _refresh())
	QuestManager.quests_changed.connect(func() -> void:
		if _open:
			_build_rows()
			_refresh())
	HubClient.state_changed.connect(func(_s: int) -> void:
		_refresh()
		if _hub_line != null:
			_hub_line.text = HubClient.status_text())


func open() -> void:
	_build_rows()
	_refresh()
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


## 掲示板に並んでいるクエストの id。
func get_listed_quest_ids() -> Array:
	return _rows.keys()


## 受注する。受注できたら掲示板を閉じて true。
func accept(quest_id: String) -> bool:
	var task_id := QuestManager.accept(quest_id)
	if task_id == "":
		_refresh()
		return false
	close_board()
	return true


func _build_rows() -> void:
	for c in _list.get_children():
		c.queue_free()
	_rows.clear()
	for q in QuestManager.quests:
		var qid := str(q.id)
		var row := UIStyle.panel(Color(1, 1, 1, 0.9), Color(0.8, 0.7, 0.55))
		_list.add_child(row)
		var h := HBoxContainer.new()
		h.add_theme_constant_override("separation", 14)
		row.add_child(h)
		var info := VBoxContainer.new()
		info.size_flags_horizontal = Control.SIZE_EXPAND_FILL
		h.add_child(info)
		var is_hub := str(q.get("source", "")) == "hub"
		if is_hub:
			var badge := UIStyle.label("【本物の依頼】", 15, Color(0.75, 0.2, 0.3), true)
			info.add_child(badge)
		info.add_child(UIStyle.label(str(q.get("title", "")), 22, Color(0.25, 0.18, 0.12), true))
		var desc := UIStyle.label(str(q.get("description", "")), 17)
		desc.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
		info.add_child(desc)
		var rw: Dictionary = q.get("rewards", {})
		var worker := str(QuestManager.WORKER_NAMES.get(str(q.get("worker_npc", "")), q.get("worker_npc", "")))
		if is_hub:
			var target := str(q.get("project_name", ""))
			info.add_child(UIStyle.label("担当エージェント：%s　対象プロジェクト：%s" % [q.get("agent_name", q.get("hub_agent", "")), target if target != "" else "（なし）"], 16, Color(0.75, 0.2, 0.3)))
		info.add_child(UIStyle.label("報酬：EXP %d ／ %d G　　担当：%s" % [int(rw.get("exp", 0)), int(rw.get("gold", 0)), worker], 17, Color(0.6, 0.4, 0.1)))
		var status := UIStyle.label("", 16, Color(0.3, 0.45, 0.7))
		info.add_child(status)
		var bar := ProgressBar.new()
		bar.custom_minimum_size = Vector2(0, 14)
		bar.show_percentage = false
		info.add_child(bar)
		var btn := UIStyle.button("受注する")
		btn.custom_minimum_size = Vector2(130, 48)
		btn.size_flags_vertical = Control.SIZE_SHRINK_CENTER
		btn.pressed.connect(_on_button.bind(qid))
		h.add_child(btn)
		_rows[qid] = {"status": status, "button": btn, "bar": bar}


func _refresh() -> void:
	if not _open and not visible:
		return
	for qid in _rows:
		var r: Dictionary = _rows[qid]
		var done := QuestManager.completed_count(qid)
		if QuestManager.is_active(qid):
			var t := QuestManager.get_progress(qid)
			r.status.text = "進行中：%s %d%%" % [t.get("step", "準備中"), int(t.get("pct", 0))]
			r.bar.visible = true
			r.bar.value = float(t.get("pct", 0))
			r.button.text = "中止する"
			r.button.disabled = false
		else:
			var reason := QuestManager.can_accept(qid)
			r.status.text = reason if reason != "" else ("受注できます" + ("（達成 %d 回）" % done if done > 0 else ""))
			r.bar.visible = false
			r.button.text = "受注する"
			r.button.disabled = reason != ""


func _on_button(qid: String) -> void:
	if QuestManager.is_active(qid):
		QuestManager.cancel(qid)
		_refresh()
	else:
		accept(qid)


func _unhandled_input(event: InputEvent) -> void:
	if _open and event.is_action_pressed("ui_cancel"):
		get_viewport().set_input_as_handled()
		close_board()
