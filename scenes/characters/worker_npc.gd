extends CharacterBody3D
## クエストを担当する作業NPC。
## 状態は IDLE / WALK / WORK / TALK のステートマシンで明示的に持つ
## （フェーズ3で LLM 対話層と AnimationTree をここにつなぐ）。

signal state_changed(new_state: int)

const ChibiBuilder := preload("res://scenes/characters/chibi_builder.gd")

enum State { IDLE, WALK, WORK, TALK }
const STATE_NAMES := ["IDLE", "WALK", "WORK", "TALK"]

## NPC ごとの見た目（主人公の白と区別できる色）。
const LOOKS := {
	"sora": {"dress_color": Color(0.24, 0.5, 0.9), "hair_color": Color(0.16, 0.18, 0.32), "hat": "headband",
		"hat_color": Color(1.0, 0.55, 0.15), "outfit": "tunic", "accent_color": Color(0.85, 0.92, 1.0),
		"pants_color": Color(0.22, 0.24, 0.35), "collar_color": Color(0.15, 0.32, 0.7)},
	"kohaku": {"dress_color": Color(0.95, 0.55, 0.18), "hair_color": Color(0.42, 0.22, 0.1), "hat": "beret",
		"hat_color": Color(0.25, 0.6, 0.38), "outfit": "tunic", "accent_color": Color(1.0, 0.95, 0.82),
		"pants_color": Color(0.35, 0.25, 0.2), "collar_color": Color(0.7, 0.3, 0.1)},
}
const IDLE_LINES := {
	"sora": ["掲示板で依頼を受けてくれたら、ボクが片付けるよ！", "コードを書くのは好きなんだ。"],
	"kohaku": ["こんにちは！掲示板、見てくれた？", "数えるのと直すのは得意だよ。"],
}

const WALK_SPEED := 2.6
const TALK_SECONDS := 3.0

@export var npc_id := "sora"
var display_name := "ソラ"
var state: int = State.IDLE
var quest_id := ""
var interact_radius := 1.9

var home_position := Vector3.ZERO
var home_facing := 0.0
var work_position := Vector3.ZERO
var work_look_at := Vector3.ZERO

var _walk_target := Vector3.ZERO
var _after_walk: int = State.IDLE
var _walk_stuck := 0.0
var _talk_timer := 0.0
var _return_state: int = State.IDLE
var _chatting := false
var _work_tween: Tween
var _chibi: Node3D
var _bubble: Label3D
var _status: Label3D
var _bubble_clear_at := -1.0
var _progress_text := ""
## Hub のクエストで、まだ作業が始まっていない（確認待ち・依頼送信中）。作業机へは行かず待つ。
var _waiting_start := false
var _waiting_text := ""
var _gravity: float = ProjectSettings.get_setting("physics/3d/default_gravity", 9.8)


func _ready() -> void:
	add_to_group("interactable")
	add_to_group("worker_npc")
	collision_layer = 4
	collision_mask = 1
	if get_node_or_null("Collision") == null:
		var cs := CollisionShape3D.new()
		cs.name = "Collision"
		var cap := CapsuleShape3D.new()
		cap.radius = 0.26
		cap.height = 1.1
		cs.shape = cap
		cs.position.y = 0.55
		add_child(cs)
	display_name = QuestManager.WORKER_NAMES.get(npc_id, npc_id)
	_chibi = ChibiBuilder.build_chibi(LOOKS.get(npc_id, LOOKS.sora))
	add_child(_chibi)
	_bubble = ChibiBuilder.make_bubble(36, 560.0)
	_bubble.position = Vector3(0, 1.75, 0)
	add_child(_bubble)
	_status = ChibiBuilder.make_bubble(28, 560.0)
	_status.modulate = Color(0.1, 0.25, 0.5)
	_status.position = Vector3(0, 1.32, 0)
	add_child(_status)
	_update_status()

	QuestManager.quest_started.connect(_on_quest_started)
	QuestManager.quest_progress.connect(_on_quest_progress)
	QuestManager.quest_said.connect(_on_quest_said)
	QuestManager.quest_finished.connect(_on_quest_finished)
	QuestManager.quest_awaiting_approval.connect(_on_quest_awaiting_approval)
	QuestManager.quest_running.connect(_on_quest_running)


## 町が配置するときに呼ぶ。
func setup(id: String, home: Vector3, facing_yaw: float, work_pos: Vector3, look_at_point: Vector3) -> void:
	npc_id = id
	home_position = home
	home_facing = facing_yaw
	work_position = work_pos
	work_look_at = look_at_point


## エリアに入ったとき、進行中のクエストがあれば作業場所から再開する。
func sync_with_quests() -> void:
	var qid := QuestManager.active_quest_for_worker(npc_id)
	global_position = home_position
	_chibi.rotation.y = home_facing
	if qid != "":
		quest_id = qid
		global_position = work_position
		_face_point(work_look_at, true)
		var t := QuestManager.get_progress(qid)
		if QuestManager.is_hub_quest(qid) and str(t.get("status", "")) in ["starting", "awaiting_approval"]:
			# まだ承認されていない／始まっていない：作業机へは行かず、確認待ちの様子で待つ
			global_position = home_position
			_waiting_start = true
			_waiting_text = "黒猫の確認待ち…" if str(t.get("status", "")) == "awaiting_approval" else "依頼を送っています…"
			show_bubble(_waiting_text, 0.0)
			_update_status()
			return
		_progress_text = "▶ %s %d%%" % [t.get("step", ""), int(t.get("pct", 0))]
		if str(t.get("last_say", "")) != "":
			show_bubble(str(t.last_say), 0.0)
		set_state(State.WORK)
	_update_status()


# ---------------------------------------------------------------- ステートマシン

func set_state(new_state: int) -> void:
	if new_state == state:
		return
	_exit_state(state)
	state = new_state
	_enter_state(new_state)
	_update_status()
	state_changed.emit(new_state)


func state_name() -> String:
	return STATE_NAMES[state]


func is_working() -> bool:
	return quest_id != "" and QuestManager.is_active(quest_id)


## Hub の承認待ち・依頼送信中で、作業はまだ始まっていない。
func is_waiting_start() -> bool:
	return _waiting_start and is_working()


func _enter_state(s: int) -> void:
	match s:
		State.WORK:
			_face_point(work_look_at, true)
			_start_work_motion()
		State.TALK:
			var p := SceneRouter.get_player()
			if p != null:
				_face_point(p.global_position, true)
		State.WALK:
			_walk_stuck = 0.0
		State.IDLE:
			pass


func _exit_state(s: int) -> void:
	match s:
		State.WORK:
			_stop_work_motion()


func walk_to(target: Vector3, then_state: int) -> void:
	_walk_target = target
	_after_walk = then_state
	if global_position.distance_to(target) < 0.2:
		global_position = target
		_exit_state(state)
		state = State.WALK
		set_state(then_state)
		return
	set_state(State.WALK)


func _physics_process(delta: float) -> void:
	if _bubble_clear_at > 0.0 and Time.get_ticks_msec() / 1000.0 >= _bubble_clear_at:
		_bubble_clear_at = -1.0
		_bubble.text = ""
	match state:
		State.WALK:
			_process_walk(delta)
		State.TALK:
			if not _chatting:
				_talk_timer -= delta
				if _talk_timer <= 0.0:
					set_state(_return_state)
		State.IDLE:
			if _chibi.rotation.y != home_facing and global_position.distance_to(home_position) < 0.3:
				_chibi.rotation.y = lerp_angle(_chibi.rotation.y, home_facing, clampf(delta * 3.0, 0, 1))


func _process_walk(delta: float) -> void:
	var to := _walk_target - global_position
	to.y = 0
	if to.length() < 0.12:
		velocity = Vector3.ZERO
		global_position = Vector3(_walk_target.x, global_position.y, _walk_target.z)
		set_state(_after_walk)
		return
	var dir := to.normalized()
	velocity = dir * WALK_SPEED
	velocity.y = 0.0 if is_on_floor() else -_gravity
	_chibi.rotation.y = lerp_angle(_chibi.rotation.y, atan2(-dir.x, -dir.z), clampf(delta * 10.0, 0, 1))
	var before := global_position
	move_and_slide()
	# 歩きの上下動
	var body: Node3D = _chibi.get_node("Body")
	body.position.y = absf(sin(Time.get_ticks_msec() / 90.0)) * 0.04
	if before.distance_to(global_position) < WALK_SPEED * delta * 0.25:
		_walk_stuck += delta
		if _walk_stuck > 2.5:
			global_position = _walk_target  # 道をふさがれたら作業場所へ回り込んだことにする
	else:
		_walk_stuck = 0.0


func _face_point(p: Vector3, instant := false) -> void:
	var to := p - global_position
	to.y = 0
	if to.length() < 0.01:
		return
	var yaw := atan2(-to.x, -to.z)
	if instant:
		_chibi.rotation.y = yaw
	else:
		_chibi.rotation.y = lerp_angle(_chibi.rotation.y, yaw, 0.3)


# ---------------------------------------------------------------- 作業中の動き

func _start_work_motion() -> void:
	_stop_work_motion()
	var body: Node3D = _chibi.get_node("Body")
	var arm_l: Node3D = body.get_node("ArmL")
	var arm_r: Node3D = body.get_node("ArmR")
	var head: Node3D = body.get_node("Head")
	_work_tween = create_tween().set_loops()
	# キーボードを叩く：左右の腕を交互に上下、体と頭が小刻みに揺れる
	_work_tween.tween_property(arm_l, "rotation_degrees:x", -75.0, 0.12)
	_work_tween.parallel().tween_property(arm_r, "rotation_degrees:x", -50.0, 0.12)
	_work_tween.parallel().tween_property(body, "position:y", 0.03, 0.12)
	_work_tween.parallel().tween_property(head, "rotation_degrees:z", 4.0, 0.12)
	_work_tween.tween_property(arm_l, "rotation_degrees:x", -50.0, 0.12)
	_work_tween.parallel().tween_property(arm_r, "rotation_degrees:x", -75.0, 0.12)
	_work_tween.parallel().tween_property(body, "position:y", 0.0, 0.12)
	_work_tween.parallel().tween_property(head, "rotation_degrees:z", -4.0, 0.12)


func _stop_work_motion() -> void:
	if _work_tween != null and _work_tween.is_valid():
		_work_tween.kill()
	_work_tween = null
	if _chibi == null:
		return
	var body: Node3D = _chibi.get_node("Body")
	body.position.y = 0.0
	body.get_node("ArmL").rotation_degrees.x = 0.0
	body.get_node("ArmR").rotation_degrees.x = 0.0
	body.get_node("Head").rotation_degrees.z = 0.0


func is_work_motion_running() -> bool:
	return _work_tween != null and _work_tween.is_valid() and _work_tween.is_running()


# ---------------------------------------------------------------- 吹き出し

## 吹き出しに出す。seconds > 0 ならその秒数で消す。
func show_bubble(text: String, seconds := 0.0) -> void:
	_bubble.text = text
	_bubble_clear_at = (Time.get_ticks_msec() / 1000.0 + seconds) if seconds > 0.0 else -1.0


func get_bubble_text() -> String:
	return _bubble.text


func get_status_text() -> String:
	return _status.text


func _update_status() -> void:
	if _status == null:
		return
	if is_working() and _waiting_start:
		_status.text = "%s（%s）" % [display_name, "確認待ち" if "確認" in _waiting_text else "依頼中"]
	elif is_working():
		_status.text = "%s（作業中）%s" % [display_name, ("\n" + _progress_text) if _progress_text != "" else ""]
	else:
		_status.text = display_name


# ---------------------------------------------------------------- 会話・チャット

func get_interact_prompt() -> String:
	return "%sと話す" % display_name


func can_interact() -> bool:
	return state != State.WALK and not _chatting


func interact(_player: Node) -> void:
	if is_working():
		show_bubble("いま作業中！用があったら T で話しかけてね。", 3.0)
		return
	var lines: Array = IDLE_LINES.get(npc_id, ["こんにちは！"])
	show_bubble(lines[randi() % lines.size()], TALK_SECONDS)
	_return_state = state
	_talk_timer = TALK_SECONDS
	set_state(State.TALK)


## チャット UI が開いたとき。
func begin_chat() -> void:
	_chatting = true
	_return_state = State.WORK if is_working() else State.IDLE
	set_state(State.TALK)


## プレイヤーの発言を作業中のエージェントに割り込みで送る。
func send_chat(text: String) -> bool:
	if not is_working():
		return false
	var ok := AgentBridge.interrupt(QuestManager.get_task_id(quest_id), text)
	if ok:
		show_bubble("（%s の話を聞いている…）" % GameState.player_name if GameState.has_name() else "（話を聞いている…）", 0.0)
		EventBus.log_line(GameState.player_name if GameState.has_name() else "あなた", text)
	return ok


func end_chat() -> void:
	if not _chatting:
		return
	_chatting = false
	if state == State.TALK:
		set_state(State.WORK if is_working() else State.IDLE)


# ---------------------------------------------------------------- クエスト連動

func _my_quest(qid: String) -> bool:
	return str(QuestManager.get_quest(qid).get("worker_npc", "")) == npc_id


func _on_quest_started(qid: String, _task_id: String) -> void:
	if not _my_quest(qid):
		return
	quest_id = qid
	_progress_text = "▶ 準備中 0%"
	if QuestManager.is_hub_quest(qid):
		# 本物の依頼：黒猫の確認（と Hub の開始）を待ってから作業机へ行く
		_waiting_start = true
		_waiting_text = "依頼を送っています…"
		show_bubble(_waiting_text, 0.0)
		_update_status()
		return
	show_bubble("「%s」だね、まかせて！" % QuestManager.get_quest(qid).get("title", ""), 0.0)
	walk_to(work_position, State.WORK)
	_update_status()


func _on_quest_awaiting_approval(qid: String) -> void:
	if qid != quest_id or not _waiting_start:
		return
	_waiting_text = "黒猫の確認待ち…"
	show_bubble(_waiting_text, 0.0)
	_update_status()


func _on_quest_running(qid: String) -> void:
	if qid != quest_id or not _waiting_start:
		return
	_waiting_start = false
	show_bubble("「%s」だね、まかせて！" % QuestManager.get_quest(qid).get("title", ""), 0.0)
	walk_to(work_position, State.WORK)
	_update_status()


func _on_quest_progress(qid: String, pct: float, step: String) -> void:
	if qid != quest_id:
		return
	_progress_text = "▶ %s %d%%" % [step, int(pct)]
	_update_status()


func _on_quest_said(qid: String, text: String) -> void:
	if qid != quest_id:
		return
	show_bubble(text, 0.0)


func _on_quest_finished(qid: String, status: String, summary: String, _rewards: Dictionary) -> void:
	if qid != quest_id:
		return
	quest_id = ""
	_progress_text = ""
	_waiting_start = false
	_chatting = false
	match status:
		"success":
			show_bubble(summary if summary != "" else "終わったよ！", 5.0)
		"failure":
			show_bubble("ごめん、うまくいかなかった…もう一度頼んでくれる？", 5.0)
		_:
			show_bubble("わかった、やめておくね。", 3.0)
	_update_status()
	walk_to(home_position, State.IDLE)
