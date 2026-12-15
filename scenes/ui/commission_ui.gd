extends Control
## 開発の委託の3つの画面（Commission が状態を持ち、ここは見せて答えを返すだけ）。
##   巻物を渡す  ヒロインに話しかけたあと：巻物を選ぶ → プロジェクトを選ぶ → 渡す（submit）→ 最初の確認に答える
##   質問        ヒロインが聞きに来たとき：選択肢か自由記述（両方も可）で答える。あとで答えることもできる
##   レビュー    完成した巻物：要約・ブランチ・worktree・diff・受け入れ確認・消費トークン・何回目か。承認か差し戻し
## 同時に開くのは1つだけ（モーダル）。テストは公開メソッド（pick_scroll など）で操作する。

signal panel_closed

const UIStyle := preload("res://scenes/ui/ui_style.gd")
const NONE := ""
const HANDOVER := "handover"
const QUESTION := "question"
const REVIEW := "review"

var mode := NONE
var _open := false

# 巻物を渡す
var _h_panel: PanelContainer
var _h_title: Label
var _h_scrolls: VBoxContainer
var _h_projects: VBoxContainer
var _h_agent: Label
var _h_detail: Label
var _h_msg: Label
var _h_confirm: Button
var _h_allow: Button
var _h_heroine := ""
var _h_scroll := ""
var _h_project := ""
var _h_task := ""
var _h_started := false
var _h_busy := false
var _h_btns: Dictionary = {}

# 質問
var _q_panel: PanelContainer
var _q_title: Label
var _q_text: Label
var _q_detail: Label
var _q_options: VBoxContainer
var _q_edit: TextEdit
var _q_send: Button
var _q_msg: Label
var _q_task := ""

# レビュー
var _r_panel: PanelContainer
var _r_title: Label
var _r_info: Label
var _r_summary: TextEdit
var _r_revise: TextEdit
var _r_approve: Button
var _r_send_back: Button
var _r_msg: Label
var _r_task := ""


func _ready() -> void:
	set_anchors_preset(Control.PRESET_FULL_RECT)
	mouse_filter = Control.MOUSE_FILTER_IGNORE
	var center := CenterContainer.new()
	center.set_anchors_preset(Control.PRESET_FULL_RECT)
	center.mouse_filter = Control.MOUSE_FILTER_IGNORE
	add_child(center)
	_build_handover(center)
	_build_question(center)
	_build_review(center)
	visible = false


func is_open() -> bool:
	return _open


func _show(m: String) -> void:
	mode = m
	_h_panel.visible = m == HANDOVER
	_q_panel.visible = m == QUESTION
	_r_panel.visible = m == REVIEW
	if not _open:
		_open = true
		visible = true
		EventBus.push_modal(self)


func _hide() -> void:
	if not _open:
		return
	_open = false
	visible = false
	mode = NONE
	EventBus.pop_modal(self)
	panel_closed.emit()


func close_all() -> void:
	match mode:
		HANDOVER: cancel_handover()
		QUESTION: dismiss_question()
		REVIEW: close_review()


func _speak(heroine_id: String, text: String) -> String:
	return "%s「%s」" % [NpcDirector.heroine_name(heroine_id), text]


# ================================================================ 巻物を渡す

func _build_handover(parent: Control) -> void:
	_h_panel = UIStyle.panel(Color(0.99, 0.96, 0.88, 0.98), Color(0.6, 0.42, 0.28))
	_h_panel.custom_minimum_size = Vector2(760, 0)
	parent.add_child(_h_panel)
	var v := VBoxContainer.new()
	v.add_theme_constant_override("separation", 8)
	_h_panel.add_child(v)
	_h_title = UIStyle.label("", 26, Color(0.45, 0.28, 0.15), true)
	_h_title.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	v.add_child(_h_title)
	v.add_child(UIStyle.label("渡す巻物", 17, Color(0.5, 0.45, 0.35), true))
	_h_scrolls = VBoxContainer.new()
	v.add_child(_h_scrolls)
	v.add_child(UIStyle.label("作業するプロジェクト", 17, Color(0.5, 0.45, 0.35), true))
	_h_projects = VBoxContainer.new()
	v.add_child(_h_projects)
	_h_agent = UIStyle.label("", 17)
	v.add_child(_h_agent)
	_h_detail = UIStyle.label("", 16)
	_h_detail.autowrap_mode = TextServer.AUTOWRAP_ARBITRARY
	v.add_child(_h_detail)
	_h_msg = UIStyle.label("", 18, Color(0.85, 0.2, 0.25))
	_h_msg.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	v.add_child(_h_msg)
	var h := HBoxContainer.new()
	h.alignment = BoxContainer.ALIGNMENT_END
	h.add_theme_constant_override("separation", 12)
	v.add_child(h)
	var cancel := UIStyle.button("やめる (Esc)")
	cancel.pressed.connect(cancel_handover)
	h.add_child(cancel)
	_h_confirm = UIStyle.button("この内容で渡す")
	_h_confirm.pressed.connect(func() -> void: confirm_submit())
	h.add_child(_h_confirm)
	_h_allow = UIStyle.button("お任せする")
	_h_allow.pressed.connect(func() -> void: allow_start())
	h.add_child(_h_allow)


## ヒロインに依頼の巻物を渡す話を始める。渡せない理由があれば、ヒロインのセリフで答えて終わる。
## 閉じる（渡した・やめた）まで待つ。
func open_handover(heroine_id: String) -> void:
	var ui: Node = get_tree().get_first_node_in_group("ui_root")
	var reason := Commission.handover_reason(heroine_id)
	if reason != "":
		if ui != null:
			await ui.dialogue.show_lines(NpcDirector.heroine_name(heroine_id), [reason])
		return
	_h_heroine = heroine_id
	_h_scroll = ""
	_h_project = ""
	_h_task = ""
	_h_started = false
	_h_busy = false
	_h_title.text = "%sに依頼の巻物を渡す" % NpcDirector.heroine_name(heroine_id)
	_h_msg.text = ""
	_h_detail.text = ""
	_h_detail.visible = false
	_rebuild_handover()
	_show(HANDOVER)
	await panel_closed
	if _h_started and ui != null:
		await ui.dialogue.show_lines(NpcDirector.heroine_name(heroine_id),
				["確かに受け取りました！工房でじっくり作ってきます。", "わからないことがあったら、聞きに来ますね。"])


func _rebuild_handover() -> void:
	for c in _h_scrolls.get_children():
		c.queue_free()
	for c in _h_projects.get_children():
		c.queue_free()
	_h_btns.clear()
	for s in Commission.request_scrolls():
		var b := UIStyle.button("「%s」" % str(s.get("title", "")), 18)
		b.toggle_mode = true
		b.alignment = HORIZONTAL_ALIGNMENT_LEFT
		b.pressed.connect(pick_scroll.bind(str(s.id)))
		_h_scrolls.add_child(b)
		_h_btns["s:" + str(s.id)] = b
	for p in HubClient.projects:
		if p is Dictionary:
			var b := UIStyle.button(str(p.get("name", p.get("id", ""))), 18)
			b.toggle_mode = true
			b.alignment = HORIZONTAL_ALIGNMENT_LEFT
			b.pressed.connect(pick_project.bind(str(p.get("id", ""))))
			_h_projects.add_child(b)
			_h_btns["p:" + str(p.get("id", ""))] = b
	var agent := Commission.agent_name_of(_h_heroine)
	_h_agent.text = "担当：%s　（エージェント：%s）" % [NpcDirector.heroine_name(_h_heroine), agent if agent != "" else "不明"]
	_refresh_handover()


func _refresh_handover() -> void:
	for k in _h_btns:
		(_h_btns[k] as Button).button_pressed = (k == "s:" + _h_scroll or k == "p:" + _h_project)
		(_h_btns[k] as Button).disabled = _h_started or _h_task != ""
	_h_confirm.visible = _h_task == ""
	_h_allow.visible = _h_task != ""
	_h_confirm.disabled = _h_busy
	_h_allow.disabled = _h_busy


func pick_scroll(scroll_id: String) -> void:
	if mode != HANDOVER or _h_task != "" or GameState.get_scroll(scroll_id).is_empty():
		return
	_h_scroll = scroll_id
	_h_msg.text = ""
	_refresh_handover()


func pick_project(project_id: String) -> void:
	if mode != HANDOVER or _h_task != "":
		return
	_h_project = project_id
	_h_msg.text = ""
	_refresh_handover()


## 「この内容で渡す」：submit を送り、最初の確認（approval）の内容を出す。
func confirm_submit() -> Dictionary:
	if mode != HANDOVER or _h_busy or _h_task != "":
		return {"ok": false, "reason": ""}
	if _h_scroll == "":
		_h_msg.text = _speak(_h_heroine, "どの巻物を渡すか選んでね。")
		return {"ok": false, "reason": _h_msg.text}
	if _h_project == "":
		_h_msg.text = _speak(_h_heroine, "どのプロジェクトで作業するか選んでね。")
		return {"ok": false, "reason": _h_msg.text}
	_h_busy = true
	_refresh_handover()
	var r: Dictionary = await Commission.submit(_h_scroll, _h_heroine, _h_project)
	_h_busy = false
	if mode != HANDOVER:
		# 送っている間に画面が閉じられた：最初の確認を「却下」で返し、担当を空ける（巻物はそのまま）
		if bool(r.get("ok", false)):
			Commission.decide_start(str(r.task_id), false)
		return r
	if not bool(r.get("ok", false)):
		_h_msg.text = _speak(_h_heroine, str(r.get("reason", "")))
		_refresh_handover()
		return r
	_h_task = str(r.task_id)
	var rq: Dictionary = r.question
	var d: Dictionary = rq.get("detail", {}) if rq.get("detail") is Dictionary else {}
	_h_title.text = str(rq.get("text", "この依頼を任せますか？"))
	_h_detail.text = "ブランチ：%s（base: %s）\nworktree：%s\n受け入れコマンド：%s" % [
			_or_none(d.get("branch", "")), _or_none(d.get("base", "")), _or_none(d.get("worktree", "")), _or_none(d.get("acceptance", ""))]
	_h_detail.visible = true
	_h_msg.text = ""
	_refresh_handover()
	return r


## 最初の確認に「任せる」と答える。巻物はここで消費され、枠に結びつく。
func allow_start() -> Dictionary:
	if mode != HANDOVER or _h_task == "" or _h_busy:
		return {"ok": false, "reason": ""}
	var r := Commission.decide_start(_h_task, true)
	if not bool(r.get("ok", false)):
		_h_msg.text = str(r.get("reason", ""))
		return r
	_h_started = true
	_hide()
	return r


## やめる。確認の途中なら「却下」を送ってから閉じる（巻物はそのまま）。
func cancel_handover() -> void:
	if mode != HANDOVER:
		return
	if _h_task != "":
		Commission.decide_start(_h_task, false)
		_h_task = ""
	_hide()


func handover_text() -> String:
	return "%s\n%s\n%s\n%s" % [_h_title.text, _h_agent.text, _h_detail.text, _h_msg.text] if mode == HANDOVER else ""


func handover_message() -> String:
	return _h_msg.text


func handover_project_ids() -> Array:
	var out: Array = []
	for k in _h_btns:
		if str(k).begins_with("p:"):
			out.append(str(k).substr(2))
	return out


# ================================================================ 質問

func _build_question(parent: Control) -> void:
	_q_panel = UIStyle.panel(Color(1, 0.98, 0.93, 0.98), Color(0.45, 0.4, 0.7))
	_q_panel.custom_minimum_size = Vector2(760, 0)
	parent.add_child(_q_panel)
	var v := VBoxContainer.new()
	v.add_theme_constant_override("separation", 8)
	_q_panel.add_child(v)
	_q_title = UIStyle.label("", 24, Color(0.35, 0.25, 0.6), true)
	_q_title.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	v.add_child(_q_title)
	_q_text = UIStyle.label("", 21)
	_q_text.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	v.add_child(_q_text)
	_q_detail = UIStyle.label("", 15, Color(0.4, 0.4, 0.5))
	_q_detail.autowrap_mode = TextServer.AUTOWRAP_ARBITRARY
	v.add_child(_q_detail)
	_q_options = VBoxContainer.new()
	_q_options.add_theme_constant_override("separation", 6)
	v.add_child(_q_options)
	_q_edit = TextEdit.new()
	_q_edit.placeholder_text = "自分の言葉で答える"
	_q_edit.wrap_mode = TextEdit.LINE_WRAPPING_BOUNDARY
	_q_edit.add_theme_font_size_override("font_size", 19)
	_q_edit.custom_minimum_size = Vector2(0, 90)
	v.add_child(_q_edit)
	_q_msg = UIStyle.label("", 17, Color(0.85, 0.2, 0.25))
	_q_msg.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	v.add_child(_q_msg)
	var h := HBoxContainer.new()
	h.alignment = BoxContainer.ALIGNMENT_END
	h.add_theme_constant_override("separation", 12)
	v.add_child(h)
	var later := UIStyle.button("あとで答える (Esc)")
	later.pressed.connect(dismiss_question)
	h.add_child(later)
	_q_send = UIStyle.button("この言葉で答える")
	_q_send.pressed.connect(func() -> void: answer_text(_q_edit.text))
	h.add_child(_q_send)


## ヒロインの質問を見せ、答えるか「あとで」にするまで待つ。
func open_question(task_id: String) -> void:
	var t := Commission.get_task(task_id)
	if t.is_empty() or (t.question as Dictionary).is_empty() or mode != NONE and _open:
		return
	_q_task = task_id
	var q: Dictionary = t.question
	_q_title.text = "%sが聞きたいことがあるみたい" % NpcDirector.heroine_name(str(t.heroine))
	_q_text.text = str(q.get("text", ""))
	var d: Variant = q.get("detail")
	_q_detail.text = _detail_text(d)
	_q_detail.visible = _q_detail.text != ""
	for c in _q_options.get_children():
		c.queue_free()
	var opts: Array = q.get("options", []) if q.get("options") is Array else []
	for o in opts:
		if not (o is Dictionary):
			continue
		var b := UIStyle.button(str(o.get("label", o.get("id", ""))), 19)
		b.alignment = HORIZONTAL_ALIGNMENT_LEFT
		b.set_meta("option_id", str(o.get("id", "")))
		b.pressed.connect(answer_option.bind(str(o.get("id", ""))))
		_q_options.add_child(b)
	var allow_text := bool(q.get("allow_text", false))
	_q_edit.visible = allow_text
	_q_send.visible = allow_text
	_q_edit.text = ""
	_q_msg.text = ""
	_show(QUESTION)
	await panel_closed


func _detail_text(d: Variant) -> String:
	if not (d is Dictionary) or (d as Dictionary).is_empty():
		return ""
	var lines: Array[String] = []
	for k in d:
		var v: Variant = d[k]
		if v is Dictionary or v is Array:
			v = JSON.stringify(v)
		var s := str(v)
		if s != "":
			lines.append("%s：%s" % [k, s.left(300)])
	return "\n".join(lines.slice(0, 8))


func answer_option(option_id: String) -> Dictionary:
	return _send_answer(option_id, _q_edit.text if _q_edit.visible else "")


func answer_text(text: String) -> Dictionary:
	return _send_answer("", text)


## 選択肢と自由記述の両方で答える（テスト・どちらでも可）。
func answer_both(option_id: String, text: String) -> Dictionary:
	return _send_answer(option_id, text)


func _send_answer(option_id: String, text: String) -> Dictionary:
	if mode != QUESTION:
		return {"ok": false, "reason": ""}
	var r := Commission.answer(_q_task, option_id, text)
	if bool(r.get("ok", false)):
		_q_task = ""
		_hide()
	else:
		_q_msg.text = str(r.get("reason", ""))
	return r


func dismiss_question() -> void:
	if mode != QUESTION:
		return
	_q_task = ""
	_hide()


func question_text() -> String:
	return "%s\n%s\n%s" % [_q_title.text, _q_text.text, _q_detail.text] if mode == QUESTION else ""


func question_option_ids() -> Array:
	var out: Array = []
	for c in _q_options.get_children():
		if not c.is_queued_for_deletion():
			out.append(str(c.get_meta("option_id", "")))
	return out


func question_allows_text() -> bool:
	return mode == QUESTION and _q_edit.visible


# ================================================================ 納品・レビュー

func _build_review(parent: Control) -> void:
	_r_panel = UIStyle.panel(Color(0.99, 0.97, 0.9, 0.98), Color(0.6, 0.42, 0.28))
	_r_panel.custom_minimum_size = Vector2(860, 0)
	parent.add_child(_r_panel)
	var v := VBoxContainer.new()
	v.add_theme_constant_override("separation", 8)
	_r_panel.add_child(v)
	_r_title = UIStyle.label("", 26, Color(0.45, 0.28, 0.15), true)
	_r_title.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	v.add_child(_r_title)
	_r_info = UIStyle.label("", 17)
	_r_info.autowrap_mode = TextServer.AUTOWRAP_ARBITRARY
	v.add_child(_r_info)
	v.add_child(UIStyle.label("要約", 16, Color(0.5, 0.45, 0.35), true))
	_r_summary = TextEdit.new()
	_r_summary.editable = false
	_r_summary.wrap_mode = TextEdit.LINE_WRAPPING_BOUNDARY
	_r_summary.add_theme_font_size_override("font_size", 17)
	_r_summary.custom_minimum_size = Vector2(0, 110)
	v.add_child(_r_summary)
	v.add_child(UIStyle.label("差し戻すときは、直してほしいところを書いてください", 16, Color(0.5, 0.45, 0.35), true))
	_r_revise = TextEdit.new()
	_r_revise.wrap_mode = TextEdit.LINE_WRAPPING_BOUNDARY
	_r_revise.add_theme_font_size_override("font_size", 18)
	_r_revise.custom_minimum_size = Vector2(0, 80)
	v.add_child(_r_revise)
	_r_msg = UIStyle.label("", 17, Color(0.85, 0.2, 0.25))
	_r_msg.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	v.add_child(_r_msg)
	var h := HBoxContainer.new()
	h.alignment = BoxContainer.ALIGNMENT_END
	h.add_theme_constant_override("separation", 12)
	v.add_child(h)
	var later := UIStyle.button("あとで見る (Esc)")
	later.pressed.connect(close_review)
	h.add_child(later)
	_r_send_back = UIStyle.button("差し戻す")
	_r_send_back.pressed.connect(func() -> void: revise(_r_revise.text))
	h.add_child(_r_send_back)
	_r_approve = UIStyle.button("承認する")
	_r_approve.pressed.connect(func() -> void: approve())
	h.add_child(_r_approve)


## 完成した巻物のレビュー画面を開く（所持品からも、手渡しの直後にも）。開けたら true。
func open_review(task_id: String) -> bool:
	if _open and mode != REVIEW:
		return false
	var data := _review_data(task_id)
	if data.is_empty():
		return false
	_r_task = task_id
	var heroine := str(data.get("heroine", ""))
	var name := NpcDirector.heroine_name(heroine) if heroine != "" else "ヒロイン"
	_r_title.text = "%sの完成した巻物：%s" % [name, str(data.get("title", ""))]
	var acc: Variant = data.get("acceptance")
	var acc_text := "（なし）"
	if acc is Dictionary:
		acc_text = ("成功" if bool(acc.get("ok", false)) else "失敗") + ("\n" + str(acc.get("tail", "")).left(400) if str(acc.get("tail", "")) != "" else "")
	_r_info.text = "%d 回目の成果\nブランチ：%s\nworktree：%s\n変更の概要：%s\n受け入れ確認：%s\n消費トークン：%s" % [
			int(data.get("round", 1)), _or_none(data.get("branch", "")), _or_none(data.get("worktree", "")),
			_or_none(data.get("diff_stat", "")), acc_text, Commission.tokens_text(data.get("usage", {}))]
	_r_summary.text = str(data.get("summary", ""))
	_r_revise.text = ""
	_r_msg.text = ""
	_show(REVIEW)
	return true


## レビュー画面の中身。いまの成果（Commission）を優先し、無ければ所持品の巻物に写した分。
func _review_data(task_id: String) -> Dictionary:
	var t := Commission.get_task(task_id)
	var scroll := Commission.result_scroll_of(task_id)
	if not t.is_empty() and not (t.ready as Dictionary).is_empty():
		var r: Dictionary = t.ready
		var out: Dictionary = r.duplicate(true)
		out["round"] = int(t.round)
		out["heroine"] = str(t.heroine)
		out["title"] = str(QuestManager.get_instance(str(t.quest_id)).get("title", ""))
		return out
	if not scroll.is_empty():
		var out: Dictionary = (scroll.get("result", {}) as Dictionary).duplicate(true)
		out["round"] = int(scroll.get("round", 1))
		out["title"] = str(scroll.get("title", ""))
		out["heroine"] = str(t.get("heroine", ""))
		return out
	return {}


func approve() -> Dictionary:
	if mode != REVIEW:
		return {"ok": false, "reason": ""}
	var r := Commission.review(_r_task, "approve")
	if bool(r.get("ok", false)):
		_hide()
	else:
		_r_msg.text = str(r.get("reason", ""))
	return r


func revise(text: String) -> Dictionary:
	if mode != REVIEW:
		return {"ok": false, "reason": ""}
	var r := Commission.review(_r_task, "revise", text)
	if bool(r.get("ok", false)):
		_hide()
	else:
		_r_msg.text = str(r.get("reason", ""))
	return r


func close_review() -> void:
	if mode != REVIEW:
		return
	_r_task = ""
	_hide()


func review_text() -> String:
	return "%s\n%s\n%s" % [_r_title.text, _r_info.text, _r_summary.text] if mode == REVIEW else ""


func review_message() -> String:
	return _r_msg.text


## ヒロインが完成した巻物を手渡しする：セリフ → 所持品に入る → レビュー画面（閉じるまで待つ）。
func hand_in(task_id: String) -> void:
	var t := Commission.get_task(task_id)
	if t.is_empty():
		return
	var ui: Node = get_tree().get_first_node_in_group("ui_root")
	var heroine := str(t.heroine)
	var summary := str((t.ready as Dictionary).get("summary", "")).split("\n")[0].left(60)
	var lines: Array = ["できました！見てください。"]
	if summary != "":
		lines.append("「%s」" % summary)
	if ui != null:
		await ui.dialogue.show_lines(NpcDirector.heroine_name(heroine), lines)
	if Commission.receive_result(task_id):
		EventBus.toast("完成した巻物を受け取った！")
	if open_review(task_id):
		await panel_closed


static func _or_none(v: Variant) -> String:
	var s := str(v)
	return s if s != "" else "（なし）"


func _unhandled_input(event: InputEvent) -> void:
	if _open and event.is_action_pressed("ui_cancel"):
		get_viewport().set_input_as_handled()
		close_all()
