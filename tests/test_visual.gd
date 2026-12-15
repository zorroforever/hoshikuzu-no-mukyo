extends "res://tests/test_case.gd"
## 見た目のセットアップ（パステル・ファンタジー調）。ヘッドレスなので描画は確かめず、設定値と構造だけを確かめる。

const MainScene := preload("res://scenes/main.tscn")
const ChibiBuilder := preload("res://scenes/characters/chibi_builder.gd")

var main: Node3D


func before_each() -> void:
	GameState.set_flag("tutorial_done", true)
	GameState.set_flag("wakeup_seen", true)
	NpcDirector.enabled = false


func after_each() -> void:
	if is_instance_valid(main):
		main.queue_free()
		main = null
	await frames(2)


func _start_main() -> void:
	main = MainScene.instantiate()
	tree().root.add_child(main)
	await wait_until(func() -> bool: return main.started and not SceneRouter.busy, 5.0, "ゲーム開始")


func _env() -> Environment:
	return (main.get_node("WorldEnvironment") as WorldEnvironment).environment


func test_environment_values() -> void:
	await _start_main()
	var env := _env()
	check(env.tonemap_mode == Environment.TONE_MAPPER_AGX or env.tonemap_mode == Environment.TONE_MAPPER_FILMIC, "トーンマップは AgX か Filmic")
	check(env.tonemap_white >= 2.5 and env.tonemap_white <= 3.5, "tonemap white が 2.5〜3.5（%s）" % env.tonemap_white)
	check(is_equal_approx(env.ambient_light_sky_contribution, 0.7), "sky contribution 0.7")
	check_eq(env.ambient_light_source, Environment.AMBIENT_SOURCE_SKY, "アンビエントは空から")
	check(env.glow_enabled, "glow 有効")
	check(is_equal_approx(env.glow_intensity, 0.4), "glow intensity 0.4")
	check(is_equal_approx(env.glow_bloom, 0.15), "glow bloom 0.15")
	check(env.fog_enabled, "fog 有効")
	check(env.sky != null and env.sky.sky_material is ProceduralSkyMaterial, "ProceduralSky")
	var sky := env.sky.sky_material as ProceduralSkyMaterial
	check(sky.sky_horizon_color.r > sky.sky_horizon_color.b, "地平線は温かい色（クリーム〜ピンク）")
	check(sky.sky_top_color.b > sky.sky_top_color.r, "天頂は淡い空色〜ラベンダー")


func test_sun_and_camera() -> void:
	await _start_main()
	var sun := main.get_node("Sun") as DirectionalLight3D
	check_eq(sun.light_color.to_html(false), "fff6e5", "Sun の色は #FFF6E5")
	check(sun.shadow_enabled and sun.shadow_blur > 1.0, "影のぼかしが上がっている（%s）" % sun.shadow_blur)
	var cam: Camera3D = main.player.get_node("CameraRig/SpringArm/Camera")
	check(cam.attributes is CameraAttributesPractical, "カメラに CameraAttributesPractical")
	var a := cam.attributes as CameraAttributesPractical
	check(a != null and a.dof_blur_far_enabled and a.dof_blur_near_enabled, "DOF の near と far が有効")
	await physics_frames(4)
	if a != null:
		var d := cam.global_position.distance_to(main.player.global_position + Vector3(0, 0.7, 0))
		main.atmosphere.update_focus()
		check(a.dof_blur_near_distance < d and a.dof_blur_far_distance > d, "プレイヤーの距離（%.1f）は near〜far の内側で、ぼかさない" % d)


func test_stardust_exists() -> void:
	await _start_main()
	var gp := main.player.get_node_or_null("Stardust") as GPUParticles3D
	check(gp != null, "星屑の GPUParticles3D がプレイヤーの周りにできている")
	if gp != null:
		check(gp.emitting and gp.amount > 0, "放出中")
		check(gp.process_material is ParticleProcessMaterial and gp.draw_pass_1 != null, "材質と描画メッシュあり")


func test_area_presets() -> void:
	await _start_main()
	await SceneRouter.change_area("town", "from_home", false)
	await frames(2)
	var base_density := _env().fog_density
	check(base_density > 0.004, "屋外は霧が出る（%s）" % base_density)
	await SceneRouter.change_area("snow_mountain", "from_waterfall", false)
	await frames(2)
	check(_env().tonemap_exposure < 1.0, "雪山は露出を下げて白飛びを避ける")
	check(_env().tonemap_white >= 2.5 and _env().tonemap_white <= 3.5, "雪山でも white は範囲内")
	await SceneRouter.change_area("home_interior", "bed", false)
	await frames(2)
	check(_env().fog_density < base_density, "室内は霧を薄くする")
	check(_env().fog_enabled, "室内でも fog 有効")


func test_toon_materials() -> void:
	var m := ChibiBuilder.mat(Color(1, 0.5, 0.5))
	check(m is ShaderMaterial, "キャラのマテリアルは ShaderMaterial")
	if m is ShaderMaterial:
		check((m as ShaderMaterial).shader.resource_path.ends_with("cute_toon.gdshader"), "cute_toon を使う")
		check_eq((m as ShaderMaterial).get_shader_parameter("albedo"), Color(1, 0.5, 0.5), "albedo を渡す")
		var names := []
		for u in (m as ShaderMaterial).shader.get_shader_uniform_list():
			names.append(u.name)
		for want in ["albedo", "albedo_texture", "rim_color", "rim_strength", "rim_power", "ramp_softness"]:
			check(want in names, "uniform %s がある" % want)
	var lens := ChibiBuilder.mat(Color(0.02, 0.02, 0.03), false, 0.08, 0.6)
	check(lens is StandardMaterial3D, "サングラスのレンズは艶を残す（トゥーンにしない）")
	var chibi := ChibiBuilder.build_chibi({"dress_color": Color.WHITE})
	var found := false
	for n in chibi.find_children("*", "MeshInstance3D", true, false):
		if (n as MeshInstance3D).material_override is ShaderMaterial:
			found = true
	check(found, "ちびキャラの体は cute_toon")
	chibi.free()


func test_shader_source_is_toon() -> void:
	var src := FileAccess.get_file_as_string("res://shaders/cute_toon.gdshader")
	check(src.contains("specular_disabled") and src.contains("void light()") and src.contains("smoothstep"), "スペキュラーなし・ランプ階調化・smoothstep")
	check(src.contains("rim_color") and src.contains("albedo_texture"), "リムライトとテクスチャに対応")
