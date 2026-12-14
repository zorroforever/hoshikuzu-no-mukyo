extends Control
## 「黒猫からの確認」：Agent Hub が本物の AI CLI を動かす前に出す承認ダイアログ。
## 許可／却下を Hub に送る（approve）。ほかのモーダルが開いているあいだは順番待ち。
## 再接続したとき snapshot にある承認待ちは、AgentBridge が再度 approval_requested を出すのでもう一度ここに並ぶ。

const UIStyle := preload("res://scenes/ui/ui_style.gd")

var _queue: Array[Dictionary] = []   # { task_id, request }
var _current: Dictionary = {}
var _open := false
var _title: Label
var _grid: GridContainer
var _prompt: Label
var _allow_btn: Button
var _deny_btn: Button
var _note: Label


func _ready() -> void:
	set_anchors_preset(Control.PRESET_FULL_RECT)
	mouse_filter = Control.MOUSE_FILTER_IGNORE
	var center := CenterContainer.new()
	center.set_anchors_preset(Control.PRESET_FULL_RECT)
	center.mouse_filter = Control.MOUSE_FILTER_IGNORE
	add_child(center)
	var p := UIStyle.panel(Color(1, 0.98, 0.93, 0.98), Color(0.15, 0.12, 0.2))
	p.custom_minimum_size = Vector2(760, 0)
	center.add_child(p)
	var v := VBoxContainer.new()
	v.add_theme_constant_override("separation", 8)
	p.add_child(v)
	v.add_child(UIStyle.label("🐈‍⬛ 黒猫からの確認", 26, Color(0.15, 0.12, 0.25), true))
	_title = UIStyle.label("", 20, Color(0.35, 0.25, 0.6), true)
	_title.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	v.add_child(_title)
	v.add_child(UIStyle.label("「本物の AI CLI を動かすぜ。次の内容でいいか確認してくれ」", 16, Color(0.4, 0.4, 0.5)))
	_grid = GridContainer.new()
	_grid.columns = 2
	_grid.add_theme_constant_override("h_separation", 14)
	_grid.add_theme_constant_override("v_separation", 4)
	v.add_child(_grid)
	v.add_child(UIStyle.label("プロンプト", 16, Color(0.5, 0.45, 0.35), true))
	var scroll := ScrollContainer.new()
	scroll.custom_minimum_size = Vector2(0, 90)
	scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	v.add_child(scroll)
	_prompt = UIStyle.label("", 17)
	_prompt.autowrap_mode = TextServer.AUTOWRAP_ARBITRARY
	_prompt.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	scroll.add_child(_prompt)
	_note = UIStyle.label("", 16, Color(0.85, 0.2, 0.25))
	v.add_child(_note)
	var h := HBoxContainer.new()
	h.alignment = BoxContainer.ALIGNMENT_END
	h.add_theme_constant_override("separation", 12)
	v.add_child(h)
	_deny_btn = UIStyle.button("却下する")
	_deny_btn.custom_minimum_size = Vector2(150, 46)
	_deny_btn.pressed.connect(deny)
	h.add_child(_deny_btn)
	_allow_btn = UIStyle.button("許可する")
	_allow_btn.custom_minimum_size = Vector2(150, 46)
	_allow_btn.pressed.connect(allow)
	h.add_child(_allow_btn)
	visible = false
	AgentBridge.approval_requested.connect(enqueue)
	AgentBridge.approval_resolved.connect(_on_resolved)
	# 既に承認待ちのものがあれば並べる
	var pending := AgentBridge.get_pending_approvals()
	for id in pending:
		enqueue(id, pending[id])


## 承認リクエストを並べる（同じ request_id は1つにまとめる）。
func enqueue(task_id: String, request: Dictionary) -> void:
	var rid := str(request.get("request_id", ""))
	if _open and str(_current.request.get("request_id", "")) == rid:
		return
	for q in _queue:
		if str(q.request.get("request_id", "")) == rid:
			return
	_queue.append({"task_id": task_id, "request": request})


func is_open() -> bool:
	return _open


func pending_count() -> int:
	return _queue.size() + (1 if _open else 0)


func current_task_id() -> String:
	return str(_current.get("task_id", "")) if _open else ""


## 表示中の内容を1つの文字列にしたもの（テスト用）。
func detail_text() -> String:
	if not _open:
		return ""
	var parts: Array[String] = [_title.text]
	for c in _grid.get_children():
		if c is Label:
			parts.append(c.text)
	parts.append(_prompt.text)
	return "\n".join(parts)


func _process(_delta: float) -> void:
	if not _open and not _queue.is_empty() and not EventBus.is_modal_open():
		_show_next()


func _show_next() -> void:
	_current = _queue.pop_front()
	var req: Dictionary = _current.request
	var d: Dictionary = req.get("detail", {}) if req.get("detail") is Dictionary else {}
	_title.text = str(req.get("title", "この依頼を実行しますか？"))
	for c in _grid.get_children():
		c.queue_free()
	_row("エージェント", str(d.get("agent", "")))
	_row("プロジェクト", _or_none(d.get("project", "")))
	_row("ブランチ", "%s（base: %s）" % [_or_none(d.get("branch", "")), _or_none(d.get("base", ""))])
	_row("worktree", _or_none(d.get("worktree", "")))
	_row("権限モード", _or_none(d.get("permission_mode", "")))
	_row("許可するツール", _list(d.get("allowed_tools", [])))
	_row("受け入れコマンド", _list(d.get("acceptance", ""), " "))
	_prompt.text = _or_none(d.get("prompt", ""))
	_note.text = ""
	_open = true
	visible = true
	EventBus.push_modal(self)
	_allow_btn.call_deferred("grab_focus")


func _row(key: String, value: String) -> void:
	var k := UIStyle.label(key, 16, Color(0.5, 0.45, 0.35), true)
	k.custom_minimum_size = Vector2(150, 0)
	_grid.add_child(k)
	var vl := UIStyle.label(value, 16)
	vl.autowrap_mode = TextServer.AUTOWRAP_ARBITRARY
	vl.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	vl.custom_minimum_size = Vector2(540, 0)
	_grid.add_child(vl)


static func _or_none(v: Variant) -> String:
	var t := str(v)
	return t if t != "" else "（なし）"


static func _list(v: Variant, sep := "、") -> String:
	if v is Array:
		var parts: Array[String] = []
		for x in v:
			parts.append(str(x))
		return sep.join(parts) if not parts.is_empty() else "（なし）"
	return _or_none(v)


func allow() -> bool:
	return _answer(true)


func deny() -> bool:
	return _answer(false)


func _answer(allow_it: bool) -> bool:
	if not _open:
		return false
	var rid := str(_current.request.get("request_id", ""))
	if not AgentBridge.respond_approval(str(_current.task_id), rid, allow_it):
		if not AgentBridge.get_pending_approvals().has(str(_current.task_id)):
			_close()   # もう承認待ちではない
		else:
			_note.text = "Hub に接続されていないため送れません。つながってからもう一度押してください。"
		return false
	_close()
	return true


func _close() -> void:
	_open = false
	visible = false
	_current = {}
	EventBus.pop_modal(self)


## 承認待ちでなくなった（開始・終了・送信済み）。並んでいるものと表示中のものを片付ける。
func _on_resolved(task_id: String) -> void:
	_queue = _queue.filter(func(q: Dictionary) -> bool: return str(q.task_id) != task_id)
	if _open and str(_current.task_id) == task_id:
		_close()
