extends "res://tests/test_case.gd"
## ワールドとヒロイン（フェーズ2-5）。
## ・エリアグラフ（経路）／InteractionQueue は部品として。
## ・NpcDirector（論理層）は、時計を手で進めて（auto_advance=false, advance(dt)）時刻どおりに動くかを確かめる。
## ・表示層（HeroineActor）の出入りと、プレイヤーのそばまで歩く動きは main.tscn の物理込みで確かめる。

const MainScene := preload("res://scenes/main.tscn")
const AreaGraph := preload("res://autoload/area_graph.gd")
const InteractionQueue := preload("res://autoload/interaction_queue.gd")
const HeroineActor := preload("res://scenes/characters/heroine_actor.gd")

var main: Node3D
var ui: CanvasLayer
var player: CharacterBody3D
var graph: RefCounted
var toasts: Array[String] = []
var modal_owner: Node


func before_each() -> void:
	graph = AreaGraph.load_file()
	toasts = []
	GameState.set_flag("tutorial_done", true)
	NpcDirector.enabled = true
	NpcDirector.auto_advance = false
	NpcDirector.auto_finish = false
	NpcDirector.seed_random(20261215)
	if not EventBus.toast_requested.is_connected(_on_toast):
		EventBus.toast_requested.connect(_on_toast)


func after_each() -> void:
	if EventBus.toast_requested.is_connected(_on_toast):
		EventBus.toast_requested.disconnect(_on_toast)
	if is_instance_valid(modal_owner):
		EventBus.pop_modal(modal_owner)
		modal_owner.queue_free()
		modal_owner = null
	NpcDirector.enabled = false
	if is_instance_valid(main):
		main.queue_free()
		main = null
	await frames(2)


func _on_toast(text: String) -> void:
	toasts.append(text)


func _start_main() -> void:
	GameState.set_flag("wakeup_seen", true)
	main = MainScene.instantiate()
	tree().root.add_child(main)
	await wait_until(func() -> bool: return main.started and not SceneRouter.busy, 5.0, "ゲーム開始")
	ui = main.ui
	player = main.player


func _enter(area_id: String, spawn_id: String) -> void:
	await SceneRouter.change_area(area_id, spawn_id, false)
	await frames(1)


func _task(state: String, answered := false, received := false) -> Dictionary:
	return {"id": "t-%s" % state, "state": state, "answered": answered, "received": received}


func _dist_xz(a: Vector3, b: Vector3) -> float:
	return Vector2(a.x - b.x, a.z - b.z).length()


# ---------------------------------------------------------------- エリアグラフ

func test_graph_shortest_paths() -> void:
	check_eq(graph.shortest_path("town", "pond"), ["town", "pond"] as Array[String], "町→池は直結の辺のほうが近い")
	check_eq(graph.shortest_path("forest", "pond"), ["forest", "pond"] as Array[String], "森→池は直結")
	check_eq(graph.shortest_path("home_exterior", "snow_mountain"),
			["home_exterior", "town", "pond", "waterfall", "snow_mountain"] as Array[String], "自宅周辺→雪山は町・池・滝を通る")
	check_eq(graph.shortest_path("pond", "pond"), ["pond"] as Array[String], "同じエリアは始点だけ")
	check_eq(graph.shortest_path("pond", "nowhere"), [] as Array[String], "存在しないエリアは空")
	check_eq(graph.path_seconds(["home_exterior", "town", "pond", "waterfall", "snow_mountain"]), 14.0 + 16.0 + 22.0 + 26.0, "所要秒数の合計")
	check_eq(graph.seconds("town", "snow_mountain"), -1.0, "辺が無ければ -1")
	for a in graph.area_ids():
		for b in graph.area_ids():
			var ab: Array = graph.shortest_path(str(a), str(b))
			var ba: Array = graph.shortest_path(str(b), str(a))
			check(not ab.is_empty(), "%s から %s へ行ける" % [a, b])
			check_eq(graph.path_seconds(ab), graph.path_seconds(ba), "%s⇔%s は往復で同じ秒数" % [a, b])
	# 森を回る道（町→森→池 = 38s）より町→池の直結（16s）が選ばれる
	check_eq(graph.path_seconds(graph.shortest_path("town", "pond")), 16.0, "町→池は16秒")


func test_graph_matches_area_scenes() -> void:
	var seen := {}
	for e in graph.edges:
		for side in [["a", "b"], ["b", "a"]]:
			var from_id: String = e[side[0]]
			var to_id: String = e[side[1]]
			if not seen.has(from_id):
				var area: Node3D = (load(SceneRouter.AREAS[from_id]) as PackedScene).instantiate()
				tree().root.add_child(area)
				await frames(1)
				seen[from_id] = area
			var area_node: Node3D = seen[from_id]
			var exit_name: String = e["%s_exit" % side[0]]
			var node := area_node.get_node_or_null(exit_name)
			check(node != null, "%s に出口 %s がある" % [from_id, exit_name])
			if node != null:
				check_eq(node.get("target_area"), to_id, "%s/%s の行き先" % [from_id, exit_name])
				check_eq(node.get("target_spawn"), e["%s_arrive" % side[1]], "%s/%s の到着スポーン" % [from_id, exit_name])
			check(area_node.get_spawn_ids().has(e["%s_arrive" % side[0]]), "%s に到着スポーン %s がある" % [from_id, e["%s_arrive" % side[0]]])
	for id in graph.area_ids():
		check(SceneRouter.has_area(str(id)), "%s は SceneRouter に登録されている" % id)
		check(not graph.wander_rects(str(id)).is_empty(), "%s にぶらぶら歩く範囲がある" % id)
	for a in seen.values():
		a.queue_free()
	await frames(2)


func test_all_areas_can_be_travelled_through_exits() -> void:
	await _start_main()
	var visited := {}
	for e in graph.edges:
		for side in [["a", "b"], ["b", "a"]]:
			var from_id: String = e[side[0]]
			var to_id: String = e[side[1]]
			await _enter(from_id, e["%s_arrive" % side[0]])
			await seconds(0.5)   # 出口が反応し始めるまでの待ち
			var pos: Vector3 = SceneRouter.current_area.get_exit_position(e["%s_exit" % side[0]])
			if not check(not is_nan(pos.x), "%s の出口がある" % from_id):
				continue
			player.global_position = Vector3(pos.x, 0.05, pos.z)
			var ok: bool = await wait_until(func() -> bool: return SceneRouter.current_area_id == to_id and not SceneRouter.busy, 4.0, "%s の出口から %s へ" % [from_id, to_id])
			if ok:
				visited["%s>%s" % [from_id, to_id]] = true
				var spawn_pos: Vector3 = SceneRouter.current_area.get_spawn_transform(e["%s_arrive" % side[1]]).origin
				check(_dist_xz(player.global_position, spawn_pos) < 1.5, "%s に着いたら入口 %s のそば" % [to_id, e["%s_arrive" % side[1]]])
	check_eq(visited.size(), graph.edges.size() * 2, "すべての辺を両方向に通れる")


# ---------------------------------------------------------------- InteractionQueue（部品）

func test_queue_priority_and_order() -> void:
	var q: RefCounted = InteractionQueue.new()
	q.request("a", "deliver")
	q.request("b", "ask")
	q.request("c", "deliver")
	check_eq(q.pending_ids(), ["b", "a", "c"], "質問が納品より先、同じなら並んだ順")
	var g: Dictionary = q.grant(true)
	check_eq(g.get("id"), "b", "質問の b に順番が渡る")
	check_eq(q.grant(true), {}, "会話中は次の人に渡さない")
	q.release("b")
	check_eq(q.grant(true).get("id"), "a", "終わったら次（a）")
	q.release("a")
	q.request("d", "ask")
	check_eq(q.grant(true).get("id"), "d", "あとから来た質問は納品の c より先")


func test_queue_waits_while_player_busy_and_skips_ineligible() -> void:
	var q: RefCounted = InteractionQueue.new()
	q.request("a", "ask")
	check_eq(q.grant(false), {}, "プレイヤーが取り込み中は渡さない")
	check(q.has("a"), "渡さなくても順番待ちには残る")
	q.request("b", "deliver")
	var g: Dictionary = q.grant(true, func(id: String) -> bool: return id != "a")
	check_eq(g.get("id"), "b", "近くにいない a は飛ばして b に渡す")
	check(q.has("a"), "飛ばされた a は待ち続ける")
	q.cancel("a")
	check(not q.has("a"), "取り消せる")
	q.clear()
	check(not q.is_busy() and q.pending_ids().is_empty(), "空にできる")


# ---------------------------------------------------------------- desired() の表（§2.4）

func test_desired_table() -> void:
	var D := NpcDirector
	check_eq(D.desired_for({}).mode, "ROAM", "担当なしは巡回")
	check_eq(D.desired_for(_task("running")).mode, "TO_WORKSHOP", "running は作業場へ")
	check_eq(D.desired_for(_task("verifying")).mode, "TO_WORKSHOP", "verifying は作業場へ")
	var ask: Dictionary = D.desired_for(_task("waiting_input"))
	check(ask.mode == "TO_PLAYER" and ask.kind == "ask", "waiting_input で未回答はプレイヤーのところへ（質問）")
	check_eq(D.desired_for(_task("waiting_input", true)).mode, "TO_WORKSHOP", "回答したら作業場へ戻る")
	var dl: Dictionary = D.desired_for(_task("awaiting_review"))
	check(dl.mode == "TO_PLAYER" and dl.kind == "deliver", "awaiting_review で未受け取りはプレイヤーのところへ（納品）")
	check_eq(D.desired_for(_task("awaiting_review", false, true)).mode, "ROAM", "受け取ったら巡回に戻る")
	check_eq(D.desired_for(_task("done")).mode, "ROAM", "終わったものは巡回")


func test_desired_drives_modes_without_player() -> void:
	# プレイヤーがいない（エリアが無い）ときの論理だけ。
	NpcDirector.place("codex", "waterfall")
	check_eq(NpcDirector.mode_of("codex"), "ROAM", "最初は巡回")
	NpcDirector.set_task("codex", _task("running"))
	check_eq(NpcDirector.mode_of("codex"), "WORK", "作業場のあるエリアにいれば、画面外ではすぐ作業")
	NpcDirector.set_task("codex", _task("awaiting_review"))
	check_eq(NpcDirector.mode_of("codex"), "TO_PLAYER", "納品に向かう")
	check_eq(NpcDirector.get_record("codex").kind, "deliver", "種類は納品")
	NpcDirector.set_task("codex", _task("awaiting_review", false, true))
	check_eq(NpcDirector.mode_of("codex"), "ROAM", "受け取られたら巡回")
	NpcDirector.set_task("codex", {})
	check_eq(NpcDirector.desired("codex").mode, "ROAM", "担当を外すと巡回")
	NpcDirector.place("claude", "forest")
	NpcDirector.set_task("claude", _task("verifying"))
	check_eq(NpcDirector.mode_of("claude"), "TO_WORKSHOP", "遠くにいれば作業場へ向かう")
	check(NpcDirector.is_in_transit("claude"), "画面外で移動が始まる")
	NpcDirector.set_task("claude", {})
	check_eq(NpcDirector.mode_of("claude"), "ROAM", "担当を外すと巡回に戻る")


# ---------------------------------------------------------------- 画面外の移動（時刻どおりに着く）

func test_offscreen_travel_arrives_on_time() -> void:
	NpcDirector.place("claude", "forest")
	var t0: float = GameState.world_time
	NpcDirector.set_task("claude", _task("running"))   # 作業場は町：森→町 20 秒
	check(NpcDirector.is_in_transit("claude"), "出発した")
	check_eq(NpcDirector.route_path("claude"), ["forest", "town"], "経路は森→町")
	check(absf(NpcDirector.eta_of("claude") - (t0 + 20.0)) < 0.001, "到着予定は20秒後")
	NpcDirector.advance(19.9)
	check(NpcDirector.is_in_transit("claude"), "19.9秒ではまだ移動中")
	check_eq(NpcDirector.mode_of("claude"), "TO_WORKSHOP", "まだ向かっている")
	NpcDirector.advance(0.2)
	check_eq(NpcDirector.area_of("claude"), "town", "20秒を過ぎたら町にいる")
	check_eq(NpcDirector.mode_of("claude"), "WORK", "画面外で作業場に着いたら作業中")
	var p: Array = NpcDirector.get_record("claude").pos
	check_eq(p.size(), 3, "作業位置が記録される")


func test_offscreen_multi_hop_travel() -> void:
	NpcDirector.place("codex", "waterfall")
	var t0: float = GameState.world_time
	NpcDirector.send_to("codex", "home_exterior")
	check_eq(NpcDirector.route_path("codex"), ["waterfall", "pond", "town", "home_exterior"], "滝→池→町→自宅周辺")
	NpcDirector.advance(21.9)
	check(NpcDirector.is_in_transit("codex"), "滝→池の途中（22秒）")
	NpcDirector.advance(0.2)
	check(NpcDirector.is_in_transit("codex"), "池を通り過ぎて、池→町の途中")
	check(absf(NpcDirector.eta_of("codex") - (t0 + 22.0 + 16.0)) < 0.001, "池→町の到着は38秒後（待たずに続けて出発）")
	NpcDirector.advance(15.8)
	check(NpcDirector.is_in_transit("codex"), "38秒の直前（%.1f 秒）はまだ" % (GameState.world_time - t0))
	NpcDirector.advance(0.2)
	check(NpcDirector.is_in_transit("codex"), "町→自宅周辺の途中")
	NpcDirector.advance(13.7)
	check(NpcDirector.is_in_transit("codex"), "52秒の直前はまだ")
	NpcDirector.advance(0.5)
	check_eq(NpcDirector.area_of("codex"), "home_exterior", "52秒で自宅周辺に着く")
	# 大きな時間を一気に進めても、時刻どおりに着く
	NpcDirector.place("pi", "forest")
	NpcDirector.send_to("pi", "home_exterior")
	NpcDirector.advance(1000.0)
	check(NpcDirector.area_of("pi") != "" or NpcDirector.is_in_transit("pi"), "大きく進めても壊れない")


func test_roam_stays_on_own_areas() -> void:
	var allowed := {
		"claude": ["town", "pond"],
		"codex": ["waterfall", "snow_mountain"],
		"gemini": ["pond", "waterfall", "snow_mountain"],
		"pi": ["forest", "town", "home_exterior"],
	}
	var visited := {"claude": {}, "codex": {}, "gemini": {}, "pi": {}}
	for id in visited:
		NpcDirector.place(id, NpcDirector.roam_areas(id)[0])
	for i in 400:
		NpcDirector.advance(5.0)
		for id in visited:
			var a: String = NpcDirector.area_of(id)
			if a != "":
				visited[id][a] = true
	for id in visited:
		for a in visited[id]:
			check(a in allowed[id], "%s は %s に来ない（巡回は %s）" % [id, a, str(NpcDirector.roam_areas(id))])
		for a in NpcDirector.roam_areas(id):
			check(visited[id].has(a), "%s は巡回エリア %s に行く" % [id, a])
		check_eq(NpcDirector.mode_of(id), "ROAM", "%s は巡回を続けている" % id)


# ---------------------------------------------------------------- 表示層：出入り

func test_heroine_appears_on_entering_and_disappears_on_leaving() -> void:
	await _start_main()
	NpcDirector.place("claude", "town")
	await _enter("town", "from_home")
	var actor: Node3D = NpcDirector.get_actor("claude")
	check(actor != null, "町に入ると同じ町にいるClaudeが現れる")
	if actor == null:
		return
	check_eq(actor.get_parent(), SceneRouter.current_area, "いまのエリアの子として出る")
	check(actor.is_in_group("heroine") and actor.is_in_group("interactable"), "調べられるヒロイン")
	check_eq(actor.get_name_text(), "Claude", "頭の上に名前が出る")
	check_eq(NpcDirector.get_actor("codex"), null, "ほかのエリアのヒロインは出ない")
	await _enter("home_exterior", "from_town")
	check_eq(NpcDirector.get_actor("claude"), null, "出ると消える（論理層には残る）")
	check_eq(NpcDirector.area_of("claude"), "town", "論理層ではまだ町にいる")
	await frames(2)
	check_eq(tree().get_nodes_in_group("heroine").size(), 0, "ヒロインのノードも残らない")
	var rec: Dictionary = NpcDirector.get_record("claude")
	check_eq((rec.pos as Array).size(), 3, "消えるときの位置が記録される")
	await _enter("town", "from_home")
	var again: Node3D = NpcDirector.get_actor("claude")
	check(again != null, "戻るとまた現れる")
	if again != null:
		check(_dist_xz(again.global_position, Vector3(rec.pos[0], 0, rec.pos[2])) < 1.0, "記録した位置のそばに現れる")


func test_heroine_arrives_at_matching_entrance() -> void:
	await _start_main()
	await _enter("town", "from_home")
	NpcDirector.place("pi", "forest")
	NpcDirector.send_to("pi", "town")
	check_eq(NpcDirector.get_actor("pi"), null, "森にいるうちは町に出ない")
	NpcDirector.advance(19.0)
	check_eq(NpcDirector.get_actor("pi"), null, "到着前は出ない")
	NpcDirector.advance(1.2)
	var actor: Node3D = NpcDirector.get_actor("pi")
	check(actor != null, "到着したら町に現れる")
	if actor != null:
		var entrance: Vector3 = SceneRouter.current_area.get_spawn_transform("from_forest").origin
		check(_dist_xz(actor.global_position, entrance) < 1.0, "森から来たので森への出口のそばに現れる")
	NpcDirector.place("gemini", "pond")
	NpcDirector.send_to("gemini", "town")
	NpcDirector.advance(17.0)
	var g: Node3D = NpcDirector.get_actor("gemini")
	check(g != null, "池から来たジェミニも現れる")
	if g != null:
		var entrance2: Vector3 = SceneRouter.current_area.get_spawn_transform("from_pond").origin
		check(_dist_xz(g.global_position, entrance2) < 1.0, "池への出口のそば")


func test_heroine_walks_out_the_exit_when_leaving() -> void:
	await _start_main()
	await _enter("forest", "from_pond")
	NpcDirector.place("pi", "forest", Vector3(-12.0, 0.05, 0.0))
	check(NpcDirector.get_actor("pi") != null, "森にパイがいる")
	var left := [false]
	NpcDirector.actor_despawned.connect(func(id: String) -> void: left[0] = true)
	NpcDirector.send_to("pi", "town")
	check(NpcDirector.get_actor("pi") != null, "出発してもすぐには消えない（出口へ歩く）")
	await wait_until(func() -> bool: return left[0], 15.0, "出口まで歩いて画面から出る")
	check(NpcDirector.is_in_transit("pi"), "出たら画面外で移動中")
	NpcDirector.advance(20.1)
	check_eq(NpcDirector.area_of("pi"), "town", "20秒後に町へ着いている")
	check_eq(NpcDirector.get_actor("pi"), null, "プレイヤーは森にいるので町のパイは出ない")


# ---------------------------------------------------------------- TO_PLAYER：エリアをまたいで追いかける

func test_to_player_follows_across_areas_and_teleport() -> void:
	await _start_main()
	await _enter("town", "from_home")
	NpcDirector.place("claude", "pond")
	NpcDirector.set_task("claude", _task("awaiting_review"))
	check_eq(NpcDirector.mode_of("claude"), "TO_PLAYER", "納品に向かう")
	check_eq(NpcDirector.route_path("claude"), ["pond", "town"], "池→町")
	NpcDirector.advance(15.9)
	check_eq(NpcDirector.get_actor("claude"), null, "着く前は出ない")
	NpcDirector.advance(0.2)
	var actor: Node3D = NpcDirector.get_actor("claude")
	check(actor != null, "町のプレイヤーのところへ来て現れる")
	if actor != null:
		check(_dist_xz(actor.global_position, SceneRouter.current_area.get_spawn_transform("from_pond").origin) < 1.0, "池からの入口に現れる")
	# プレイヤーが別のエリア（自宅周辺）へ移ると、そこへ追いかける
	await _enter("home_exterior", "from_town")
	check_eq(NpcDirector.get_actor("claude"), null, "プレイヤーが去ったので町のアクターは消える")
	check(NpcDirector.is_in_transit("claude") or NpcDirector.area_of("claude") == "town", "追いかける")
	check_eq(NpcDirector.route_path("claude").back(), "home_exterior", "行き先は自宅周辺に引き直される")
	NpcDirector.advance(14.2)
	check_eq(NpcDirector.area_of("claude"), "home_exterior", "町→自宅周辺（14秒）で着く")
	check(NpcDirector.get_actor("claude") != null, "自宅周辺に現れる")
	# 帰還の巻物で自宅の中へ瞬間移動すると、そこへ向かう
	GameState.add_item("return_scroll", 1)
	var res: Dictionary = await Items.use_return_scroll()
	check(bool(res.get("ok", false)), "帰還の巻物が使えた: %s" % str(res))
	check_eq(NpcDirector.player_area(), "home_interior", "ディレクターが瞬間移動先を知っている")
	check_eq(NpcDirector.get_actor("claude"), null, "元のエリアのアクターは消える")
	check_eq(NpcDirector.route_path("claude").back(), "home_interior", "巻物で自宅に戻ったプレイヤーのところへ向かう")
	NpcDirector.advance(3.2)
	check_eq(NpcDirector.area_of("claude"), "home_interior", "自宅周辺→自宅（3秒）で着く")
	check(NpcDirector.get_actor("claude") != null, "自宅の中に現れる")


func test_to_player_replans_only_when_destination_changes() -> void:
	await _start_main()
	await _enter("town", "from_home")
	NpcDirector.place("gemini", "snow_mountain")
	NpcDirector.set_task("gemini", _task("waiting_input"))
	var path1: Array = NpcDirector.route_path("gemini")
	var eta1: float = NpcDirector.eta_of("gemini")
	NpcDirector.advance(5.0)
	check_eq(NpcDirector.route_path("gemini"), path1, "目的地が同じなら経路は変わらない")
	check_eq(NpcDirector.eta_of("gemini"), eta1, "到着予定も変わらない")
	# 移動中にプレイヤーが動いたら、いま進んでいる辺の終点から引き直す（到着時刻は保つ）
	await _enter("forest", "from_town")
	var path2: Array = NpcDirector.route_path("gemini")
	check_eq(path2[0], "snow_mountain", "出発したエリアが先頭")
	check_eq(path2[1], "waterfall", "いま進んでいる辺（雪山→滝）は変えない")
	check_eq(path2.back(), "forest", "行き先だけが森に変わる")
	check_eq(NpcDirector.eta_of("gemini"), eta1, "進行中の辺の到着時刻は保たれる")


# ---------------------------------------------------------------- InteractionQueue（NpcDirector と結ぶ）

func test_interaction_queue_waits_while_player_busy_then_ask_first() -> void:
	await _start_main()
	await _enter("town", "from_home")
	var pp: Vector3 = player.global_position
	NpcDirector.place("claude", "town", pp + Vector3(1.8, 0, 0))
	NpcDirector.place("codex", "town", pp + Vector3(-1.8, 0, 0))
	var started: Array[String] = []
	NpcDirector.interaction_started.connect(func(id: String, kind: String) -> void: started.append("%s:%s" % [id, kind]))
	modal_owner = Node.new()
	tree().root.add_child(modal_owner)
	EventBus.push_modal(modal_owner)   # プレイヤーが会話やメニューの最中
	NpcDirector.set_task("claude", _task("awaiting_review"))
	NpcDirector.set_task("codex", _task("waiting_input"))
	NpcDirector.advance(0.1)
	check_eq(NpcDirector.mode_of("claude"), "TO_PLAYER", "プレイヤーが取り込み中は話しかけずに待つ（Claude）")
	check_eq(NpcDirector.mode_of("codex"), "TO_PLAYER", "同じく待つ（Codex）")
	check(started.is_empty(), "どちらも話しかけていない")
	check(NpcDirector.queue.has("claude") and NpcDirector.queue.has("codex"), "順番待ちには並んでいる")
	EventBus.pop_modal(modal_owner)
	NpcDirector.advance(0.1)
	check_eq(started, ["codex:ask"], "取り込みが終わったら、質問（Codex）が先に話しかける")
	check_eq(NpcDirector.mode_of("codex"), "ASK", "Codex は質問中")
	check_eq(NpcDirector.mode_of("claude"), "TO_PLAYER", "Claude（納品）はまだ待つ")
	NpcDirector.advance(1.0)
	check_eq(started.size(), 1, "会話は同時に1つだけ")
	NpcDirector.finish_interaction("codex")
	NpcDirector.advance(0.1)
	check_eq(started, ["codex:ask", "claude:deliver"], "終わったら次（Claude）の番")
	check_eq(NpcDirector.mode_of("claude"), "DELIVER", "Claude は納品中")
	NpcDirector.finish_interaction("claude")


func test_leaving_area_cancels_interaction_wait() -> void:
	await _start_main()
	await _enter("town", "from_home")
	NpcDirector.place("pi", "town", player.global_position + Vector3(1.8, 0, 0))
	NpcDirector.set_task("pi", _task("waiting_input"))
	NpcDirector.advance(0.1)
	check_eq(NpcDirector.mode_of("pi"), "ASK", "近くにいれば話しかける")
	await _enter("home_exterior", "from_town")
	check_eq(NpcDirector.mode_of("pi"), "TO_PLAYER", "プレイヤーが去ったら話しかけは取り消され、追いかける")
	check(not NpcDirector.queue.is_busy(), "順番は返される")


# ---------------------------------------------------------------- 保存

func test_npc_records_save_and_load() -> void:
	NpcDirector.place("gemini", "snow_mountain")
	NpcDirector.send_to("gemini", "pond")   # 雪山→滝→池
	NpcDirector.advance(10.0)
	var before: Dictionary = NpcDirector.get_record("gemini")
	NpcDirector.place("pi", "forest", Vector3(4.0, 0.05, 3.0))
	NpcDirector._rec("pi")["met"] = true
	NpcDirector._rec("pi")["talk_count"] = 2
	check(GameState.save_game(), "保存できる")
	var d: Dictionary = read_save(GameState.save_path)
	check_eq(int(d.get("schema_version", 0)), GameState.SCHEMA_VERSION, "保存形式は現行の版")
	check(d.has("npcs") and (d.npcs as Dictionary).has("gemini"), "npcs にヒロインが入る")
	check(float(d.get("world_time", -1.0)) >= 10.0, "ワールド時計も保存される")
	GameState.reset_state()
	check(GameState.npcs.is_empty(), "初期状態では空")
	check(GameState.load_game(), "読み込める")
	GameState.set_flag("tutorial_done", true)
	var after: Dictionary = NpcDirector.get_record("gemini")
	check_eq(after.area_id, before.area_id, "移動中の状態が戻る（area_id）")
	check_eq(after.route.path, before.route.path, "経路が戻る")
	check(absf(float(after.route.eta) - float(before.route.eta)) < 0.001, "到着予定が戻る")
	check(NpcDirector.is_met("pi"), "met が戻る")
	check_eq(NpcDirector.get_record("pi").talk_count, 2, "話した回数が戻る")
	check_eq(NpcDirector.area_of("pi"), "forest", "いる場所が戻る")
	check_eq(NpcDirector.get_record("pi").pos.size(), 3, "位置が戻る")
	# 戻したあとも時刻どおりに進む（雪山→滝 26秒＋滝→池 22秒 = 出発から48秒）
	var depart: float = float(NpcDirector.get_record("gemini").route.depart_at)
	NpcDirector.advance(depart + 48.0 - GameState.world_time - 0.1)
	check(NpcDirector.is_in_transit("gemini"), "到着予定の直前はまだ移動中")
	NpcDirector.advance(0.2)
	check_eq(NpcDirector.area_of("gemini"), "pond", "到着予定を過ぎたら池に着く")


func test_npc_record_normalizes_broken_save() -> void:
	GameState.npcs = {
		"pi": {"area_id": "nowhere", "mode": "ASK", "route": "x", "pos": [1], "met": true},
		"codex": {"area_id": "", "mode": "TO_PLAYER", "kind": "ask", "route": {"path": ["pond"], "idx": 0, "eta": 5.0}},
		"junk": 5,
	}
	GameState.world_time = 0.0
	NpcDirector.reset_runtime()
	var pi: Dictionary = NpcDirector.get_record("pi")
	check(graph.has_area(pi.area_id), "存在しないエリアは巡回エリアに直る")
	check_eq(pi.mode, "ROAM", "会話の途中は巡回に戻る")
	check_eq(pi.pos, [], "壊れた位置は捨てる")
	check(bool(pi.met), "met は残る")
	var cx: Dictionary = NpcDirector.get_record("codex")
	check(cx.area_id != "", "経路が壊れた移動中は、いるエリアに置き直す")
	NpcDirector.advance(1.0)   # 壊れていても動く


func test_save_schema_v3_migrates_to_v4() -> void:
	GameState.from_dict({"schema_version": 3, "player_name": "テスト", "level": 2, "gold": 50})
	check_eq(GameState.level, 2, "古い保存の中身は残る")
	check(GameState.npcs.is_empty(), "v3 には npcs が無いので空")
	check_eq(GameState.world_time, 0.0, "ワールド時計は0")
	check_eq(int(GameState.to_dict().schema_version), 4, "書き出しは v4")


# ---------------------------------------------------------------- 会話・出会い

func test_meeting_sets_met_once_with_toast_and_signal() -> void:
	await _start_main()
	await _enter("town", "from_home")
	NpcDirector.place("claude", "town", player.global_position + Vector3(1.8, 0, 0))
	var met: Array[String] = []
	NpcDirector.heroine_met.connect(func(id: String) -> void: met.append(id))
	check(not NpcDirector.is_met("claude"), "最初は会っていない")
	var actor: Node3D = NpcDirector.get_actor("claude")
	check(actor != null, "Claude がいる")
	check_eq(player.find_interact_target(), actor, "話しかけられる")
	check_eq(actor.get_interact_prompt(), "Claudeと話す", "プロンプト")
	actor.interact(player)   # E キー
	await wait_until(func() -> bool: return ui.dialogue.is_open(), 3.0, "会話が始まる")
	check_eq(ui.dialogue.current_speaker(), "Claude", "話し手は Claude")
	check_eq(actor.state_name(), "TALK", "会話中は立ち止まる")
	check(NpcDirector.is_met("claude"), "会ったら met になる")
	check_eq(met, ["claude"], "友達になった信号が1回")
	check(toasts.any(func(t: String) -> bool: return "友達になった" in t), "「友達になった」と出る")
	check_eq(NpcDirector.mode_of("claude"), "TALK", "論理層も会話中")
	for i in 20:
		if ui.dialogue.is_open():
			ui.dialogue.advance()
		await frames(2)
	check(not ui.dialogue.is_open(), "会話が終わる")
	check_eq(NpcDirector.mode_of("claude"), "ROAM", "会話が終わったらもとの動きに戻る")
	toasts.clear()
	actor.interact(player)
	await wait_until(func() -> bool: return ui.dialogue.is_open(), 3.0, "2回目の会話")
	for i in 20:
		if ui.dialogue.is_open():
			ui.dialogue.advance()
		await frames(2)
	check_eq(met, ["claude"], "2回目は友達になった信号を出さない")
	check(not toasts.any(func(t: String) -> bool: return "友達になった" in t), "2回目は出ない")
	check_eq(NpcDirector.get_record("claude").talk_count, 2, "話した回数が数えられる")


func test_each_heroine_has_idle_lines_and_intro() -> void:
	var seen := {}
	for id in NpcDirector.heroine_ids():
		var def: Dictionary = NpcDirector.def_of(id)
		var lines: Array = def.get("lines", [])
		check(lines.size() >= 2 and lines.size() <= 3, "%s の口ぐせは2〜3個" % id)
		check(str(def.get("intro", "")) != "", "%s に自己紹介がある" % id)
		for l in lines:
			check(not seen.has(l), "セリフが重ならない: %s" % l)
			seen[l] = true
	check_eq(NpcDirector.heroine_ids().size(), 4, "ヒロインは4人")


# ---------------------------------------------------------------- 見た目（色と小物で見分けられる）

func test_heroines_are_distinguishable() -> void:
	var holder := Node3D.new()
	tree().root.add_child(holder)
	var colors := {}
	var markers := {"claude": "ParasolCanopy", "codex": "GlassRim", "gemini": "TwinTail", "pi": "Backpack"}
	var heights := {}
	for id in NpcDirector.heroine_ids():
		var def: Dictionary = NpcDirector.def_of(id)
		var actor: Node3D = HeroineActor.new()
		actor.setup(id, str(def.name), HeroineActor.parse_look(def.look))
		holder.add_child(actor)
		await frames(1)
		check(actor.find_child(markers[id], true, false) != null, "%s の目印の小物 %s がある" % [id, markers[id]])
		check_eq(actor.get_name_text(), str(def.name), "%s の名前が頭の上に出る" % id)
		var key := "%s/%s" % [str(def.look.dress_color), str(def.look.hair_color)]
		check(not colors.has(key), "%s は服と髪の色の組み合わせが他と違う" % id)
		colors[key] = true
		heights[id] = actor.scale.y * float(def.look.scale)
		for other in markers:
			if other != id:
				check(actor.find_child(markers[other], true, false) == null, "%s に %s の小物は付かない" % [id, other])
	holder.queue_free()
	check(float(NpcDirector.def_of("pi").look.scale) < 1.0 and float(NpcDirector.def_of("gemini").look.scale) > 1.0, "背丈も違う（Pi は小さく、Gemini は高い）")


# ---------------------------------------------------------------- 物理込み：歩いて来て話しかける・作業場

func test_heroine_walks_to_player_and_conversation_starts() -> void:
	await _start_main()
	await _enter("town", "from_home")
	NpcDirector.auto_advance = true
	NpcDirector.auto_finish = false
	var start: Vector3 = player.global_position + Vector3(8.0, 0.0, 0.0)
	NpcDirector.place("claude", "town", Vector3(start.x, 0.05, start.z))
	var actor: Node3D = NpcDirector.get_actor("claude")
	check(actor != null, "同じエリアに Claude がいる")
	var d0: float = _dist_xz(actor.global_position, player.global_position)
	check(d0 > 5.0, "最初は離れている（%.1fm）" % d0)
	var started: Array[String] = []
	NpcDirector.interaction_started.connect(func(id: String, kind: String) -> void: started.append(kind))
	NpcDirector.set_task("claude", _task("awaiting_review"))
	await wait_until(func() -> bool: return not started.is_empty(), 20.0, "歩いてきて話しかける")
	check_eq(started, ["deliver"], "納品の会話が始まる")
	check(is_instance_valid(actor), "同じアクター")
	check(_dist_xz(actor.global_position, player.global_position) <= 2.6, "プレイヤーのそばまで来ている")
	check(actor.get_bubble_text() != "", "話しかける吹き出しが出る")
	check_eq(NpcDirector.mode_of("claude"), "DELIVER", "納品中")
	check_eq(player.find_interact_target(), actor, "プレイヤーが話しかけられる距離")
	actor.interact(player)
	await wait_until(func() -> bool: return ui.dialogue.is_open(), 3.0, "会話が開く")
	check_eq(ui.dialogue.current_speaker(), "Claude", "話し手は Claude")
	for i in 30:
		if ui.dialogue.is_open():
			ui.dialogue.advance()
		await frames(2)
	check(not ui.dialogue.is_open(), "会話が終わる")
	check(NpcDirector.mode_of("claude") in ["ROAM", "TO_PLAYER"], "終わったら次の動きへ")
	NpcDirector.auto_advance = false


func test_heroine_walks_to_workshop_and_works() -> void:
	await _start_main()
	await _enter("town", "from_home")
	NpcDirector.auto_advance = true
	NpcDirector.place("claude", "town", Vector3(-4.0, 0.05, 2.0))
	var actor: Node3D = NpcDirector.get_actor("claude")
	check(actor != null, "町に Claude がいる")
	NpcDirector.set_task("claude", _task("running"))
	check_eq(NpcDirector.mode_of("claude"), "TO_WORKSHOP", "作業場へ向かう")
	await wait_until(func() -> bool: return NpcDirector.mode_of("claude") == "WORK", 20.0, "作業場へ着いて作業を始める")
	var ws: Vector3 = NpcDirector.workshop_pos("claude")
	check(_dist_xz(actor.global_position, ws) < 0.5, "作業場の位置にいる（%s）" % str(actor.global_position))
	await frames(5)
	check_eq(actor.state_name(), "WORK", "表示層も作業中")
	check(actor.is_work_motion_running(), "作業モーションが動いている")
	# 担当が外れたら巡回に戻り、作業モーションは止まる
	NpcDirector.set_task("claude", {})
	check_eq(NpcDirector.mode_of("claude"), "ROAM", "担当が外れたら巡回")
	await frames(10)
	check(not actor.is_work_motion_running(), "作業モーションは止まる")
	NpcDirector.auto_advance = false


func test_workshop_work_is_remembered_offscreen() -> void:
	# 作業中のヒロインは、プレイヤーが別のエリアにいる間も作業場にいる。戻ると作業中の姿で現れる。
	await _start_main()
	await _enter("town", "from_home")
	NpcDirector.place("claude", "town")
	NpcDirector.set_task("claude", _task("running"))
	NpcDirector.auto_advance = true
	await wait_until(func() -> bool: return NpcDirector.mode_of("claude") == "WORK", 20.0, "作業場に着く")
	NpcDirector.auto_advance = false
	await _enter("home_exterior", "from_town")
	NpcDirector.advance(60.0)
	check_eq(NpcDirector.mode_of("claude"), "WORK", "離れていても作業を続ける（Hub が無ければ WORK のまま）")
	await _enter("town", "from_home")
	var actor: Node3D = NpcDirector.get_actor("claude")
	check(actor != null, "戻ると作業場にいる")
	if actor != null:
		check(_dist_xz(actor.global_position, NpcDirector.workshop_pos("claude")) < 0.6, "作業場の位置")
		await frames(5)
		check(actor.is_work_motion_running(), "作業モーションをしている")
