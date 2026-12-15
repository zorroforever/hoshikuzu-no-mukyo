extends "res://tests/test_case.gd"
## 開発の委託の流れ（フェーズ2-7）：巻物を渡す → 質問 → 納品 → レビュー（差し戻し・承認）→ 報酬 → 対話ログ。
## Hub（mock アダプタ。ヒロイン gemini が質問・差し戻しを起こす）は tools/check.sh が hub/tools/run_with_hub.py で起動する。
## Hub が要るテストは、環境変数 HZ_TEST_HUB_URL が無ければ SKIP と表示して何もしない。

const MainScene := preload("res://scenes/main.tscn")

var main: Node3D
var ui: CanvasLayer
var player: CharacterBody3D
var skipped := false
var hub_url := ""
var token_file := ""
var needs_hub := true
var toasts: Array[String] = []


func before_each() -> void:
	toasts = []
	hub_url = OS.get_environment("HZ_TEST_HUB_URL")
	token_file = OS.get_environment("HZ_TEST_HUB_TOKEN_FILE")
	GameState.set_flag("tutorial_done", true)
	GameState.set_flag("wakeup_seen", true)
	NpcDirector.enabled = true
	NpcDirector.auto_advance = false
	NpcDirector.auto_finish = false
	NpcDirector.seed_random(20261217)
	QuestManager.seed_random(4242)
	HubClient.reconnect_min_sec = 0.2
	HubClient.reconnect_max_sec = 0.5
	if not EventBus.toast_requested.is_connected(_on_toast):
		EventBus.toast_requested.connect(_on_toast)
	skipped = false


func after_each() -> void:
	if EventBus.toast_requested.is_connected(_on_toast):
		EventBus.toast_requested.disconnect(_on_toast)
	HubClient.suppress_ack = false
	# Hub に残した委託を片付ける（次のテストの submit が「同じヒロインに2件目」で断られないように）
	if HubClient.is_ready():
		for q in GameState.quests.duplicate():
			if str(q.type) == QuestManager.TYPE_COMMISSION and str(q.get("task_id", "")) != "":
				QuestManager.abandon(str(q.id))
		await seconds(0.6)
	HubClient.stop()
	NpcDirector.enabled = false
	if is_instance_valid(main):
		main.queue_free()
		main = null
	await frames(2)


func _on_toast(text: String) -> void:
	toasts.append(text)


func _start_main() -> void:
	main = MainScene.instantiate()
	tree().root.add_child(main)
	await wait_until(func() -> bool: return main.started and not SceneRouter.busy, 5.0, "ゲーム開始")
	ui = main.ui
	player = main.player
	await SceneRouter.change_area("town", "from_home", false)
	await frames(1)


## Hub につなぐ。環境変数が無ければ true（＝このテストは飛ばす）。
func _skip_without_hub() -> bool:
	if hub_url == "":
		skipped = true
		print("    SKIP: HZ_TEST_HUB_URL が無い（tools/check.sh か hub/tools/run_with_hub.py 経由で動かす）")
		return true
	return false


func _connect() -> void:
	HubClient.protocol = 3
	HubClient.configure(hub_url, token_file)
	HubClient.start()
	await wait_until(func() -> bool: return HubClient.is_ready(), 10.0, "Hub に接続できる")


func _give_scroll(prompt: String) -> String:
	var s := GameState.add_scroll({"item_id": "request_scroll", "title": Items.make_title(prompt), "prompt": prompt,
			"created_at": int(Time.get_unix_time_from_system())})
	return str(s.id)


## 掲示板で委託を受け、巻物を持ち、ヒロインを町のプレイヤーのそばに置く。
func _prepare(heroine: String, prompt := "README の見出しを整えてください。") -> String:
	var qid := QuestManager.accept_offer("commission")
	check(qid != "", "委託を受けた")
	var sid := _give_scroll(prompt)
	NpcDirector.place(heroine, "town", player.global_position + Vector3(2.0, 0, 0))
	return sid


func _close_dialogue() -> void:
	var n := 0
	while ui.dialogue.is_open() and n < 40:
		ui.dialogue.advance()
		await frames(2)
		n += 1


## 巻物を渡して「お任せする」まで進める。task_id を返す。
func _hand_over(heroine: String, sid: String, project := "testrepo") -> String:
	var h: Control = ui.commission
	h.open_handover(heroine)
	await wait_until(func() -> bool: return h.is_open() and h.mode == "handover", 5.0, "渡す画面が開く")
	h.pick_scroll(sid)
	h.pick_project(project)
	var r: Dictionary = await h.confirm_submit()
	check(bool(r.get("ok", false)), "submit が通る: %s" % str(r))
	var task_id := str(r.get("task_id", ""))
	var ar: Dictionary = h.allow_start()
	check(bool(ar.get("allowed", false)), "お任せする: %s" % str(ar))
	await wait_until(func() -> bool: return ui.dialogue.is_open(), 5.0, "受け取りのセリフが出る")
	await _close_dialogue()
	return task_id


## NpcDirector の時計を進めながら、条件が成り立つのを待つ。
func _pump(cond: Callable, timeout_sec: float, msg: String) -> bool:
	var end := Time.get_ticks_msec() + int(timeout_sec * 1000.0)
	while Time.get_ticks_msec() < end:
		if cond.call():
			return true
		NpcDirector.advance(1.0)
		await physics_frames(4)
	return check(false, "時間切れ: " + msg)


func _wait_mode(heroine: String, mode: String) -> void:
	await wait_until(func() -> bool: return NpcDirector.mode_of(heroine) == mode, 10.0, "%s が %s になる" % [heroine, mode])


# ---------------------------------------------------------------- 全体の流れ（質問2回・差し戻し1回）

func test_full_story_question_delivery_revision_approve_reward() -> void:
	if _skip_without_hub():
		return
	await _start_main()
	await _connect()
	var sid := _prepare("gemini")
	var qid := QuestManager.find_open_commission()
	var level_gold := GameState.gold
	# 1. 渡す
	var task_id := await _hand_over("gemini", sid)
	check(task_id != "", "task_id がある")
	check(GameState.get_scroll(sid).is_empty(), "巻物は消費された")
	check_eq(QuestManager.get_instance(qid).task_id, task_id, "枠が task_id に結びつく")
	check_eq(QuestManager.get_instance(qid).heroine, "gemini", "担当が結びつく")
	check("作業中" in QuestManager.state_label(QuestManager.get_instance(qid)), "状態は作業中")
	# 2. 権限の質問：本人が来て聞く
	var h: Control = ui.commission
	await _pump(func() -> bool: return h.is_open() and h.mode == "question", 90.0, "権限の確認を聞きに来る")
	check_eq(NpcDirector.mode_of("gemini"), "ASK", "ヒロインは質問中")
	check("README.md" in h.question_text(), "質問の内容が出る: %s" % h.question_text())
	check("allow" in h.question_option_ids() and "deny" in h.question_option_ids(), "選択肢: %s" % str(h.question_option_ids()))
	var r1: Dictionary = h.answer_option("allow")
	check(bool(r1.get("ok", false)), "答えられる")
	await wait_until(func() -> bool: return NpcDirector.mode_of("gemini") != "ASK", 5.0, "質問が終わる")
	check(NpcDirector.mode_of("gemini") in ["TO_WORKSHOP", "WORK", "ROAM"], "答えたあとは工房へ戻る: %s" % NpcDirector.mode_of("gemini"))
	# 3. 聞き返し（clarify）：選択肢で答える
	await _pump(func() -> bool: return h.is_open() and h.mode == "question", 90.0, "聞き返しに来る")
	check("見出し" in h.question_text(), "聞き返しの内容: %s" % h.question_text())
	check(h.question_option_ids().size() == 2, "選択肢が2つ: %s" % str(h.question_option_ids()))
	var opt: String = h.question_option_ids()[0]
	check(bool(h.answer_option(opt).get("ok", false)), "選択肢で答えた")
	# 4. 納品
	await _pump(func() -> bool: return ui.dialogue.is_open() or (h.is_open() and h.mode == "review"), 90.0, "完成した巻物を持って来る")
	check_eq(NpcDirector.mode_of("gemini"), "DELIVER", "手渡し中")
	await _close_dialogue()
	await wait_until(func() -> bool: return h.is_open() and h.mode == "review", 5.0, "レビュー画面が開く")
	check(Commission.has_result_scroll(task_id), "完成した巻物が所持品に入った")
	var rt: String = h.review_text()
	check("1 回目" in rt, "何回目か: %s" % rt)
	check("ブランチ" in rt and "worktree" in rt and "消費トークン" in rt, "項目が並ぶ: %s" % rt)
	check("見出し" in rt or "整え" in rt, "要約が出る: %s" % rt)
	check_eq(QuestManager.state_label(QuestManager.get_instance(qid)), "レビュー待ち", "状態はレビュー待ち")
	# 閉じて、所持品からもう一度開ける
	h.close_review()
	check(not h.is_open(), "その場で閉じられる")
	check(Commission.has_result_scroll(task_id), "巻物は手元に残る")
	var inv: Control = ui.inventory
	inv.open()
	var key := "scroll:" + str(Commission.result_scroll_of(task_id).id)
	inv.select(key)
	check("レビュー" in inv._use_btn.text, "所持品の「使う」はレビューになる")
	inv.use_selected()
	check(h.is_open() and h.mode == "review", "所持品からレビューが開く")
	# 5. 差し戻し
	check(not bool(h.revise("   ").get("ok", false)), "修正点が空なら差し戻せない")
	check(bool(h.revise("見出しを英語にしてください。").get("ok", false)), "差し戻した")
	check(not Commission.has_result_scroll(task_id), "巻物は返した")
	await wait_until(func() -> bool: return Commission.get_task(task_id).get("round", 1) == 2 and Commission.get_task(task_id).state == "running", 10.0, "2回目の作業が始まる")
	check(NpcDirector.mode_of("gemini") in ["TO_WORKSHOP", "WORK", "ROAM"], "工房へ戻る: %s" % NpcDirector.mode_of("gemini"))
	# 6. 再納品 → 承認
	await _pump(func() -> bool: return ui.dialogue.is_open() or (h.is_open() and h.mode == "review"), 90.0, "2回目の納品")
	await _close_dialogue()
	await wait_until(func() -> bool: return h.is_open() and h.mode == "review", 5.0, "レビュー画面（2回目）")
	check("2 回目" in h.review_text(), "2回目の成果: %s" % h.review_text())
	check(bool(h.approve().get("ok", false)), "承認した")
	await wait_until(func() -> bool: return QuestManager.get_instance(qid).get("state", "") == "completed", 10.0, "委託が達成になる")
	var done := QuestManager.get_instance(qid)
	var tokens := int(done.tokens)
	check(tokens > 0, "消費トークンが記録される: %d" % tokens)
	check_eq(int(done.granted.exp), 100 + tokens / 1000, "EXP は 100 + トークン/1000（切り捨て）")
	check_eq(int(done.granted.gold), 100, "ゴールド100")
	check_eq(GameState.gold - level_gold, 100, "ゴールドが付いた")
	check(GameState.has_rewarded(task_id), "報酬済みに記録")
	check(Commission.get_task(task_id).is_empty(), "タスクは片付く")
	check(not Commission.has_result_scroll(task_id), "完成した巻物は無い")
	# 7. 対話ログが履歴で読める
	await wait_until(func() -> bool: return Commission.has_full_log(task_id), 10.0, "Hub の対話ログが届く")
	var log: Control = ui.quest_log
	log.open("history")
	log.select(qid)
	await frames(2)
	var lines: Array = log.detail_lines()
	var text := "\n".join(lines)
	check("README の見出しを整えてください。" in text, "依頼の文が残る")
	check("README.md を書き換えてもいいですか？" in text, "権限の質問が残る")
	check("見出しは日本語と英語のどちらにしますか？" in text, "聞き返しが残る")
	check("見出しを英語にしてください。" in text, "差し戻しの文が残る")
	check("question" in text and "answer" in text and "revision" in text, "種類が出る")
	log.close_log()
	# セーブには上限つきの写しが残る
	check(QuestManager.get_log(qid).size() <= Commission.SAVE_LOG_ENTRIES, "セーブの写しは上限以内")
	check(QuestManager.get_log(qid).size() >= 5, "写しにも要点が残る")


# ---------------------------------------------------------------- 自由記述で答える・再起動して質問が残っている

func test_restart_with_pending_question_and_free_text() -> void:
	if _skip_without_hub():
		return
	await _start_main()
	await _connect()
	var sid := _prepare("claude")
	var qid := QuestManager.find_open_commission()
	Commission.debug_params = {"scenario": {"turns": [
		{"steps": ["読む"], "step_seconds": 0.05, "clarify": {"question": "どのファイルを直しますか？"}, "usage": {"input": 100, "output": 50}},
		{"steps": ["書く"], "step_seconds": 0.05, "final": "{prompt} に答えて直しました。", "usage": {"input": 100, "output": 50}},
	]}}
	var task_id := await _hand_over("claude", sid)
	var h: Control = ui.commission
	await _pump(func() -> bool: return h.is_open() and h.mode == "question", 90.0, "聞き返しに来る")
	check(h.question_allows_text(), "選択肢が無いので自由記述で答える")
	# 閉じる（あとで）→ 再起動 → もう一度聞きに来る
	h.dismiss_question()
	check(Commission.get_task(task_id).state == "waiting_input", "まだ質問が残っている")
	await seconds(0.2)
	HubClient.stop()
	main.queue_free()
	await frames(2)
	QuestManager.forget_all()
	AgentBridge.forget_all()
	Commission.reset()
	NpcDirector.reset_runtime()
	QuestManager.clear_hub_quests()
	GameState.load_game()
	check_eq(QuestManager.get_instance(qid).task_id, task_id, "セーブから委託の結びつきが戻る")
	await _start_main()
	NpcDirector.place("claude", "town", player.global_position + Vector3(2.0, 0, 0))
	await _connect()
	await wait_until(func() -> bool: return Commission.get_task(task_id).get("state", "") == "waiting_input", 10.0, "Hub の質問が復元される")
	check_eq(Commission.state_text(task_id), "質問あり", "状態は質問あり")
	await _pump(func() -> bool: return ui.commission.is_open() and ui.commission.mode == "question", 90.0, "再起動のあとでも質問に来る")
	check(not bool(ui.commission.answer_text("  ").get("ok", false)), "空の答えは送れない")
	check(bool(ui.commission.answer_text("README.md です").get("ok", false)), "自由記述で答えた")
	await _pump(func() -> bool: return ui.dialogue.is_open() or (ui.commission.is_open() and ui.commission.mode == "review"), 90.0, "納品")
	await _close_dialogue()
	await wait_until(func() -> bool: return ui.commission.is_open() and ui.commission.mode == "review", 5.0, "レビュー")
	check("README.md です" in ui.commission.review_text() or "答えて" in ui.commission.review_text(), "自由記述がエージェントに届いた: %s" % ui.commission.review_text())
	ui.commission.close_review()


# ---------------------------------------------------------------- 報酬は1回だけ（再接続・ack 未達）

func test_reward_only_once_across_reconnect() -> void:
	if _skip_without_hub():
		return
	await _start_main()
	await _connect()
	var sid := _prepare("pi")
	var qid := QuestManager.find_open_commission()
	Commission.debug_params = {"scenario": {"turns": [
		{"steps": ["書く"], "step_seconds": 0.05, "final": "できました。", "usage": {"input": 5000, "output": 2500}},
	]}}
	var task_id := await _hand_over("pi", sid)
	var h: Control = ui.commission
	await _pump(func() -> bool: return ui.dialogue.is_open() or (h.is_open() and h.mode == "review"), 90.0, "納品")
	await _close_dialogue()
	await wait_until(func() -> bool: return h.is_open() and h.mode == "review", 5.0, "レビュー")
	HubClient.suppress_ack = true   # ack が届かない（つなぎ直しで success がまた届く）
	var gold0 := GameState.gold
	check(bool(h.approve().get("ok", false)), "承認")
	await wait_until(func() -> bool: return QuestManager.get_instance(qid).get("state", "") == "completed", 10.0, "達成")
	var granted: Dictionary = QuestManager.get_instance(qid).granted
	check_eq(int(granted.exp), 107, "7500 トークン → 100 + 7 EXP")
	check_eq(GameState.gold - gold0, 100, "ゴールドは1回目で付く")
	for i in 2:
		HubClient.drop_connection()
		await wait_until(func() -> bool: return HubClient.is_ready(), 10.0, "再接続")
		await seconds(0.4)
	check_eq(GameState.gold - gold0, 100, "再接続を重ねても二重に付かない")
	check_eq(QuestManager.get_history().size(), 1, "履歴は1件のまま")
	HubClient.suppress_ack = false
	HubClient.drop_connection()
	await wait_until(func() -> bool: return HubClient.is_ready(), 10.0, "再接続して ack する")
	await seconds(0.4)
	check_eq(GameState.gold - gold0, 100, "ack のあとも1回")
	check(GameState.has_rewarded(task_id), "報酬済み")


# ---------------------------------------------------------------- 破棄で Hub に cancel

func test_abandon_cancels_task_and_npc_returns_to_roam() -> void:
	if _skip_without_hub():
		return
	await _start_main()
	await _connect()
	var sid := _prepare("codex")
	var qid := QuestManager.find_open_commission()
	Commission.debug_params = {"scenario": {"turns": [{"steps": ["待つ"], "step_seconds": 0.05, "hold": true}]}}
	var task_id := await _hand_over("codex", sid)
	check(NpcDirector.mode_of("codex") in ["TO_WORKSHOP", "WORK"], "工房へ向かう: %s" % NpcDirector.mode_of("codex"))
	var log: Control = ui.quest_log
	log.open()
	log.select(qid)
	check(log.request_abandon(), "破棄の確認")
	check(log.confirm_abandon(), "破棄した")
	log.close_log()
	check_eq(QuestManager.get_instance(qid).state, "abandoned", "履歴に破棄で残る")
	check(Commission.get_task(task_id).is_empty(), "タスクは消える")
	check_eq(NpcDirector.mode_of("codex"), "ROAM", "ヒロインは歩き回りに戻る")
	# Hub 側でも取り消される：同じヒロインにもう一度渡せる
	await seconds(0.6)
	var qid2 := QuestManager.accept_offer("commission")
	var sid2 := _give_scroll("次の依頼です。")
	check(qid2 != "", "もう一度受けられる")
	check_eq(Commission.handover_reason("codex"), "", "Hub 側の取り消しが済み、また渡せる")
	check(not sid2.is_empty(), "")


# ---------------------------------------------------------------- 渡せない理由（Hub なしでも動く）

func test_refusal_lines_without_hub() -> void:
	await _start_main()
	QuestManager.accept_offer("commission")
	var sid := _give_scroll("何かを作ってください。")
	NpcDirector.place("claude", "town", player.global_position + Vector3(2.0, 0, 0))
	check(Commission.can_offer(), "巻物があるので渡す話が出る")
	var reason := Commission.handover_reason("claude")
	check("Hub" in reason and "つながっていなく" in reason, "Hub に未接続: %s" % reason)
	ui.commission.open_handover("claude")
	await wait_until(func() -> bool: return ui.dialogue.is_open(), 5.0, "ヒロインのセリフで断られる")
	check_eq(ui.dialogue.current_speaker(), NpcDirector.heroine_name("claude"), "ヒロインの口で")
	check("つながっていなく" in ui.dialogue.current_text(), "理由が出る: %s" % ui.dialogue.current_text())
	check(not ui.commission.is_open(), "渡す画面は開かない")
	await _close_dialogue()
	check(not GameState.get_scroll(sid).is_empty(), "巻物は消費されない")
	var r: Dictionary = await Commission.submit(sid, "claude", "testrepo")
	check(not bool(r.get("ok", false)) and str(r.reason) != "", "submit も理由つきで断られる")


func test_refusal_when_no_slot_or_busy() -> void:
	if _skip_without_hub():
		return
	await _start_main()
	await _connect()
	var sid := _give_scroll("枠が無いとき。")
	var r := Commission.handover_reason("claude")
	check("掲示板" in r, "委託を受けていない: %s" % r)
	QuestManager.accept_offer("commission")
	check_eq(Commission.handover_reason("claude"), "", "受けていれば渡せる")
	check("担当" in Commission.handover_reason("nobody") or Commission.handover_reason("nobody") != "", "知らないヒロインは断る")
	check(not sid.is_empty(), "")


# ---------------------------------------------------------------- 完成した巻物の表示（トークン不明）・セーブの上限

func test_review_shows_unknown_tokens_without_hub() -> void:
	await _start_main()
	var qid := QuestManager.accept_offer("commission")
	QuestManager.bind_commission("t-unknown", "pi")
	Commission.tasks["t-unknown"] = {"id": "t-unknown", "heroine": "pi", "state": "awaiting_review", "round": 2, "question": {},
			"ready": {"summary": "要約です", "branch": "hz/t-unknown", "worktree": "/tmp/wt", "diff_stat": " a.txt | 1 +",
			"acceptance": {"ok": true, "tail": "OK"}, "usage": {"known": false, "total_tokens": 0}},
			"usage": {}, "step": "", "answered": false, "approving": false, "quest_id": qid}
	check(ui.commission.open_review("t-unknown"), "レビューが開く")
	var t: String = ui.commission.review_text()
	check("不明" in t, "トークンは「不明」: %s" % t)
	check("2 回目" in t and "hz/t-unknown" in t and "/tmp/wt" in t and "a.txt" in t and "要約です" in t and "成功" in t, "全部の項目: %s" % t)
	ui.commission.close_review()
	check_eq(Commission.tokens_text({"known": true, "total_tokens": 1234}), "1234", "分かるときは数")
	check_eq(Commission.tokens_of({"known": false, "total_tokens": 99}), 0, "不明は 0 として数える")


func test_saved_log_is_capped_but_full_log_is_kept_in_memory() -> void:
	var qid := QuestManager.accept_offer("commission")
	QuestManager.bind_commission("t-big", "claude")
	var entries: Array = []
	for i in 1000:
		entries.append({"ts": 1767225600 + i, "kind": "say", "actor": "claude", "text": "あ".repeat(8000)})
	Commission._on_history({"task_id": "t-big", "entries": entries})
	var q := QuestManager.get_instance(qid)
	check(Commission.has_full_log("t-big"), "全文はメモリに持つ")
	check_eq(Commission.display_log(q).size(), 1000, "画面には全部出す")
	check(int(Commission.display_log(q)[0].text.length()) == 8000, "全文は切らない")
	var saved: Array = q.log
	check(saved.size() <= Commission.SAVE_LOG_ENTRIES, "セーブの写しは %d 件以内: %d" % [Commission.SAVE_LOG_ENTRIES, saved.size()])
	var longest := 0
	for e in saved:
		longest = maxi(longest, str(e.text).length())
	check(longest <= Commission.SAVE_LOG_TEXT, "1件の文字数も上限以内: %d" % longest)
	GameState.save_game()
	var size := FileAccess.get_file_as_bytes(GameState.save_path).size()
	check(size < 200 * 1024, "セーブは小さいまま: %d bytes" % size)
