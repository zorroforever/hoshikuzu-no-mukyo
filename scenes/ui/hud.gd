extends Control
## HUD：名前・レベル・EXP・ゴールド、進行中のタスクと進捗、操作ヒント、トースト、レベルアップ表示、会話ログ。

const UIStyle := preload("res://scenes/ui/ui_style.gd")

const TOAST_SECONDS := 3.2
const LOG_LINES := 5

var last_toast := ""
var toast_history: Array[String] = []
var levelup_count := 0

var _name: Label
var _level: Label
var _exp_bar: ProgressBar
var _exp_text: Label
var _gold: Label
var _hub: Label
var _tasks_box: VBoxContainer
var _tasks_panel: PanelContainer
var _prompt: Label
var _toasts: VBoxContainer
var _levelup: Label
var _log: Label
var _log_lines: Array[String] = []


func _ready() -> void:
	set_anchors_preset(Control.PRESET_FULL_RECT)
	mouse_filter = Control.MOUSE_FILTER_IGNORE
	_build_status()
	_build_tasks()
	_build_bottom()
	_build_toasts()
	GameState.stats_changed.connect(_refresh_stats)
	GameState.level_up.connect(_on_level_up)
	EventBus.toast_requested.connect(show_toast)
	EventBus.interact_prompt_changed.connect(_on_prompt)
	EventBus.log_message.connect(_on_log)
	QuestManager.quest_started.connect(func(_q: String, _t: String) -> void: _refresh_tasks())
	QuestManager.quest_progress.connect(func(_q: String, _p: float, _s: String) -> void: _refresh_tasks())
	QuestManager.quest_finished.connect(func(_q: String, _s: String, _m: String, _r: Dictionary) -> void: _refresh_tasks())
	QuestManager.quests_changed.connect(_refresh_tasks)
	Commission.task_changed.connect(func(_t: String) -> void: _refresh_tasks())
	_refresh_stats()
	_refresh_tasks()


func _build_status() -> void:
	var p := UIStyle.panel(Color(1, 1, 1, 0.85))
	p.position = Vector2(16, 16)
	p.custom_minimum_size = Vector2(300, 0)
	p.mouse_filter = Control.MOUSE_FILTER_IGNORE
	add_child(p)
	var v := VBoxContainer.new()
	p.add_child(v)
	var h := HBoxContainer.new()
	v.add_child(h)
	_name = UIStyle.label("", 22, Color(0.3, 0.2, 0.5), true)
	_name.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	h.add_child(_name)
	_level = UIStyle.label("", 22, Color(0.85, 0.45, 0.1), true)
	h.add_child(_level)
	_exp_bar = ProgressBar.new()
	_exp_bar.custom_minimum_size = Vector2(0, 12)
	_exp_bar.show_percentage = false
	v.add_child(_exp_bar)
	var h2 := HBoxContainer.new()
	v.add_child(h2)
	_exp_text = UIStyle.label("", 15, Color(0.4, 0.4, 0.5))
	_exp_text.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	h2.add_child(_exp_text)
	_gold = UIStyle.label("", 18, Color(0.75, 0.55, 0.05), true)
	h2.add_child(_gold)
	_hub = UIStyle.label("", 15)
	v.add_child(_hub)
	HubClient.state_changed.connect(func(_s: int) -> void: _refresh_hub())
	_refresh_hub()


func _build_tasks() -> void:
	_tasks_panel = UIStyle.panel(Color(1, 1, 1, 0.85), Color(0.3, 0.55, 0.85))
	_tasks_panel.anchor_left = 1.0
	_tasks_panel.anchor_right = 1.0
	_tasks_panel.offset_left = -380
	_tasks_panel.offset_right = -16
	_tasks_panel.offset_top = 16
	_tasks_panel.mouse_filter = Control.MOUSE_FILTER_IGNORE
	add_child(_tasks_panel)
	var v := VBoxContainer.new()
	_tasks_panel.add_child(v)
	v.add_child(UIStyle.label("進行中のタスク", 18, Color(0.2, 0.4, 0.7), true))
	_tasks_box = VBoxContainer.new()
	v.add_child(_tasks_box)


func _build_bottom() -> void:
	_prompt = UIStyle.label("", 22, Color.WHITE, true)
	_prompt.add_theme_color_override("font_outline_color", Color(0.15, 0.1, 0.3))
	_prompt.add_theme_constant_override("outline_size", 8)
	_prompt.anchor_left = 0.0
	_prompt.anchor_right = 1.0
	_prompt.anchor_top = 1.0
	_prompt.anchor_bottom = 1.0
	_prompt.offset_top = -250
	_prompt.offset_bottom = -215
	_prompt.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_prompt.visible = false
	add_child(_prompt)

	_log = UIStyle.label("", 15, Color.WHITE)
	_log.add_theme_color_override("font_outline_color", Color(0, 0, 0, 0.8))
	_log.add_theme_constant_override("outline_size", 6)
	_log.anchor_top = 1.0
	_log.anchor_bottom = 1.0
	_log.offset_left = 16
	_log.offset_right = 620
	_log.offset_top = -200
	_log.offset_bottom = -40
	_log.vertical_alignment = VERTICAL_ALIGNMENT_BOTTOM
	_log.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	add_child(_log)

	var help := UIStyle.label("WASD/矢印：移動　E：調べる・話す　I：所持品　J：クエスト　T：チャット　Q/R・右ドラッグ：カメラ　Esc：閉じる　F9：最初から", 14, Color.WHITE)
	help.add_theme_color_override("font_outline_color", Color(0, 0, 0, 0.7))
	help.add_theme_constant_override("outline_size", 5)
	help.anchor_top = 1.0
	help.anchor_bottom = 1.0
	help.anchor_right = 1.0
	help.offset_left = 16
	help.offset_top = -30
	help.offset_bottom = -6
	help.horizontal_alignment = HORIZONTAL_ALIGNMENT_RIGHT
	help.offset_right = -16
	add_child(help)


func _build_toasts() -> void:
	_toasts = VBoxContainer.new()
	_toasts.anchor_left = 0.5
	_toasts.anchor_right = 0.5
	_toasts.offset_left = -300
	_toasts.offset_right = 300
	_toasts.offset_top = 20
	_toasts.alignment = BoxContainer.ALIGNMENT_BEGIN
	_toasts.mouse_filter = Control.MOUSE_FILTER_IGNORE
	add_child(_toasts)
	_levelup = UIStyle.label("", 56, Color(1.0, 0.8, 0.2), true)
	_levelup.add_theme_color_override("font_outline_color", Color(0.5, 0.2, 0.05))
	_levelup.add_theme_constant_override("outline_size", 14)
	_levelup.set_anchors_preset(Control.PRESET_CENTER)
	_levelup.offset_left = -400
	_levelup.offset_right = 400
	_levelup.offset_top = -120
	_levelup.offset_bottom = -40
	_levelup.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_levelup.pivot_offset = Vector2(400, 40)
	_levelup.visible = false
	add_child(_levelup)


func _refresh_stats() -> void:
	if _name == null:
		return
	_name.text = GameState.player_name if GameState.has_name() else "？？？"
	_level.text = "Lv %d" % GameState.level
	var need := GameState.exp_required(GameState.level)
	_exp_bar.max_value = need
	_exp_bar.value = GameState.exp
	_exp_text.text = "EXP %d / %d" % [GameState.exp, need]
	_gold.text = "%d G" % GameState.gold


func _refresh_hub() -> void:
	_hub.text = HubClient.status_text()
	var c := Color(0.5, 0.5, 0.55)
	match HubClient.state:
		HubClient.State.CONNECTED: c = Color(0.1, 0.55, 0.3)
		HubClient.State.AUTH_FAILED: c = Color(0.85, 0.2, 0.25)
		HubClient.State.CONNECTING, HubClient.State.AUTHENTICATING: c = Color(0.75, 0.55, 0.05)
	_hub.add_theme_color_override("font_color", c)


## HUD に出ている Hub の状態（テスト用）。
func get_hub_text() -> String:
	return _hub.text


func _refresh_tasks() -> void:
	for c in _tasks_box.get_children():
		c.queue_free()
	var ids := QuestManager.get_active_quest_ids()
	var mine := QuestManager.get_active_quests()
	_tasks_panel.visible = not ids.is_empty() or not mine.is_empty()
	for qid in ids:
		var q := QuestManager.get_quest(qid)
		var t := QuestManager.get_progress(qid)
		var who := str(QuestManager.WORKER_NAMES.get(str(q.get("worker_npc", "")), ""))
		var l := UIStyle.label("%s：%s" % [who, q.get("title", "")], 16)
		_tasks_box.add_child(l)
		var bar := ProgressBar.new()
		bar.custom_minimum_size = Vector2(0, 16)
		bar.value = float(t.get("pct", 0))
		_tasks_box.add_child(bar)
		var s := UIStyle.label("▶ %s %d%%" % [t.get("step", "準備中"), int(t.get("pct", 0))], 14, Color(0.3, 0.45, 0.7))
		_tasks_box.add_child(s)
	# 掲示板で受けたクエスト（捜索・委託・流れ星）
	for q in mine:
		var who := ""
		if str(q.type) == QuestManager.TYPE_COMMISSION and str(q.get("heroine", "")) != "":
			who = "（%s）" % NpcDirector.heroine_name(str(q.heroine))
		_tasks_box.add_child(UIStyle.label("【%s】%s　%s%s" % [QuestManager.type_label(str(q.type)), q.title, QuestManager.state_label(q), who], 15, Color(0.3, 0.3, 0.45)))


## HUD に出ている進行中タスクの行（テスト用）。
func get_task_lines() -> Array[String]:
	var out: Array[String] = []
	for c in _tasks_box.get_children():
		if c is Label and not c.is_queued_for_deletion():
			out.append(c.text)
	return out


func show_toast(text: String) -> void:
	last_toast = text
	toast_history.append(text)
	var p := UIStyle.panel(Color(0.2, 0.18, 0.35, 0.9), Color(1.0, 0.85, 0.4))
	p.mouse_filter = Control.MOUSE_FILTER_IGNORE
	var l := UIStyle.label(text, 19, Color.WHITE)
	l.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	l.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	p.add_child(l)
	_toasts.add_child(p)
	var tw := p.create_tween()
	tw.tween_interval(TOAST_SECONDS)
	tw.tween_property(p, "modulate:a", 0.0, 0.4)
	tw.tween_callback(p.queue_free)


func _on_level_up(new_level: int) -> void:
	levelup_count += 1
	_levelup.text = "レベルアップ！ Lv %d" % new_level
	_levelup.visible = true
	_levelup.scale = Vector2(0.3, 0.3)
	_levelup.modulate.a = 1.0
	var tw := _levelup.create_tween()
	tw.tween_property(_levelup, "scale", Vector2.ONE, 0.35).set_trans(Tween.TRANS_BACK).set_ease(Tween.EASE_OUT)
	tw.tween_interval(1.6)
	tw.tween_property(_levelup, "modulate:a", 0.0, 0.5)
	tw.tween_callback(func() -> void: _levelup.visible = false)
	EventBus.log_line("システム", "レベルが %d に上がった！" % new_level)


func is_levelup_visible() -> bool:
	return _levelup.visible


func _on_prompt(text: String) -> void:
	_prompt.text = text
	_prompt.visible = text != ""


func get_prompt_text() -> String:
	return _prompt.text


func _on_log(speaker: String, text: String) -> void:
	_log_lines.append("%s：%s" % [speaker, text] if speaker != "" else text)
	while _log_lines.size() > LOG_LINES:
		_log_lines.pop_front()
	_log.text = "\n".join(_log_lines)
