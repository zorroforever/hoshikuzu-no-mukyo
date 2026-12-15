extends Node
## 見た目の一括セットアップ：パステル・ファンタジー調の環境光・Glow・Fog・箱庭の DOF・星屑パーティクル。
## main.gd の _ready から `setup(main)` で呼ぶ（autoload ではない）。
##  1. WorldEnvironment：Filmic トーンマップ（white 3.0）、淡い空、空由来のアンビエント（sky contribution 0.7）
##  2. Glow（intensity 0.4 / bloom 0.15）と、地平線になじむ淡い Fog
##  3. Sun（#FFF6E5）と影のぼかし
##  4. カメラに CameraAttributesPractical を付け、手前と奥だけを軽くぼかす（プレイヤーの距離に焦点）
##  5. プレイヤーの周りに舞う星屑（GPUParticles3D）
## トゥーン（cute_toon）は ChibiBuilder.mat() が材質として配る。
## エリアごとの空気感は PRESETS で上書きする（室内は霧を薄く、雪山は白飛びを避ける）。

const SUN_COLOR := Color("#FFF6E5")

const BASE := {
	"tonemap_white": 3.0,
	"tonemap_exposure": 1.0,
	"fog_density": 0.006,
	"dof_amount": 0.08,
}
const PRESETS := {
	"home_interior": {"fog_density": 0.0008, "dof_amount": 0.05},
	"snow_mountain": {"tonemap_white": 3.3, "tonemap_exposure": 0.88, "fog_density": 0.004},
	"town": {"fog_density": 0.005},
	"waterfall": {"fog_density": 0.008},
	"forest": {"fog_density": 0.009},
}

var world_environment: WorldEnvironment
var sun: DirectionalLight3D
var camera: Camera3D
var player: Node3D
var stardust: GPUParticles3D
var area_id := ""


## main（ルート）にぶら下がる WorldEnvironment / Sun / プレイヤーのカメラを探して、1〜5 をすべて当てる。
func setup(main: Node3D) -> void:
	name = "VisualAtmosphere"
	world_environment = main.get_node_or_null("WorldEnvironment") as WorldEnvironment
	sun = main.get_node_or_null("Sun") as DirectionalLight3D
	player = main.get_node_or_null("World/Player") as Node3D
	if player != null:
		camera = player.get_node_or_null("CameraRig/SpringArm/Camera") as Camera3D
	if world_environment != null:
		if world_environment.environment == null:
			world_environment.environment = Environment.new()
		apply_environment(world_environment.environment)
	if sun != null:
		apply_sun(sun)
	if camera != null:
		apply_camera(camera)
	if player != null:
		stardust = make_stardust()
		player.add_child(stardust)
	var container := main.get_node_or_null("World/AreaContainer")
	if container != null:
		container.child_entered_tree.connect(_on_area_entered)
	update_focus()


func _process(_delta: float) -> void:
	update_focus()


func _on_area_entered(node: Node) -> void:
	var id = node.get("area_id")
	if id is String:
		apply_area(id)


## エリアごとの上書きを当てる。
func apply_area(id: String) -> void:
	area_id = id
	var p := preset_for(id)
	if world_environment != null and world_environment.environment != null:
		apply_environment(world_environment.environment, p)
	if camera != null and camera.attributes is CameraAttributesPractical:
		(camera.attributes as CameraAttributesPractical).dof_blur_amount = p["dof_amount"]


static func preset_for(id: String) -> Dictionary:
	var p := BASE.duplicate()
	p.merge(PRESETS.get(id, {}), true)
	return p


# ---------------------------------------------------------------- 1・2 環境

static func apply_environment(env: Environment, p: Dictionary = BASE) -> void:
	# 空：淡い空色〜ラベンダー、地平線は温かいクリーム〜淡いピンク
	var sky_mat := ProceduralSkyMaterial.new()
	sky_mat.sky_top_color = Color(0.60, 0.72, 0.98)
	sky_mat.sky_horizon_color = Color(1.0, 0.91, 0.88)
	sky_mat.sky_curve = 0.18
	sky_mat.ground_horizon_color = Color(1.0, 0.91, 0.88)
	sky_mat.ground_bottom_color = Color(0.72, 0.70, 0.86)
	sky_mat.ground_curve = 0.1
	sky_mat.sun_angle_max = 20.0
	var sky := Sky.new()
	sky.sky_material = sky_mat
	env.background_mode = Environment.BG_SKY
	env.sky = sky
	# アンビエント：空の色を拾い、影が真っ黒にならない淡いラベンダーを混ぜる
	env.ambient_light_source = Environment.AMBIENT_SOURCE_SKY
	env.ambient_light_color = Color(0.86, 0.82, 1.0)
	env.ambient_light_sky_contribution = 0.7
	env.ambient_light_energy = 1.0
	# トーンマップ：白い帽子・ワンピース・雪山を飛ばさない
	env.tonemap_mode = Environment.TONE_MAPPER_FILMIC
	env.tonemap_white = p["tonemap_white"]
	env.tonemap_exposure = p["tonemap_exposure"]
	# Glow：星屑・サングラス・街灯がふんわり光る
	env.glow_enabled = true
	env.glow_intensity = 0.4
	env.glow_bloom = 0.15
	env.glow_hdr_threshold = 0.9
	env.glow_blend_mode = Environment.GLOW_BLEND_MODE_SCREEN
	# Fog：地平線になじむ淡い色。奥行きと夢の空気感
	env.fog_enabled = true
	env.fog_light_color = Color(0.95, 0.89, 0.96)
	env.fog_density = p["fog_density"]
	env.fog_sky_affect = 0.25
	env.fog_aerial_perspective = 0.25
	# SSAO はやわらかく
	env.ssao_enabled = true
	env.ssao_intensity = 1.2
	env.ssao_radius = 1.0


# ---------------------------------------------------------------- 3 光

static func apply_sun(light: DirectionalLight3D) -> void:
	light.light_color = SUN_COLOR
	light.shadow_enabled = true
	light.shadow_blur = 2.5
	light.directional_shadow_max_distance = 60.0


# ---------------------------------------------------------------- 4 箱庭のカメラ

static func apply_camera(cam: Camera3D, p: Dictionary = BASE) -> void:
	var attrs := CameraAttributesPractical.new()
	attrs.dof_blur_far_enabled = true
	attrs.dof_blur_near_enabled = true
	attrs.dof_blur_amount = p["dof_amount"]
	cam.attributes = attrs
	focus_on(cam, 5.5)


## 焦点距離 dist（カメラからプレイヤーまで）に合わせて、手前と奥だけを軽くぼかす。ちびキャラ自身はぼかさない。
static func focus_on(cam: Camera3D, dist: float) -> void:
	var attrs := cam.attributes as CameraAttributesPractical
	if attrs == null:
		return
	attrs.dof_blur_near_distance = maxf(0.4, dist - 1.8)
	attrs.dof_blur_near_transition = 1.5
	attrs.dof_blur_far_distance = dist + 4.0
	attrs.dof_blur_far_transition = 10.0


func update_focus() -> void:
	if camera == null or player == null or not is_instance_valid(camera) or not is_instance_valid(player):
		return
	if not camera.is_inside_tree() or not player.is_inside_tree():
		return
	var d := camera.global_position.distance_to(player.global_position + Vector3(0, 0.7, 0))
	focus_on(camera, clampf(d, 1.5, 12.0))


# ---------------------------------------------------------------- 5 星屑

## プレイヤーの子にして使う。local_coords = false なので、歩いても粒は空気中に残ってゆっくり舞う。
static func make_stardust() -> GPUParticles3D:
	var gp := GPUParticles3D.new()
	gp.name = "Stardust"
	gp.amount = 90
	gp.lifetime = 9.0
	gp.preprocess = 9.0
	gp.local_coords = false
	gp.position = Vector3(0, 2.2, 0)
	gp.visibility_aabb = AABB(Vector3(-14, -6, -14), Vector3(28, 14, 28))
	gp.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF

	var grad := Gradient.new()
	grad.offsets = PackedFloat32Array([0.0, 0.25, 0.6, 1.0])
	grad.colors = PackedColorArray([
		Color(1.0, 0.92, 0.6, 0.0),    # 淡い金色で現れ
		Color(1.0, 0.9, 0.55, 1.0),
		Color(0.6, 0.88, 1.0, 0.9),    # 水色へ
		Color(0.7, 0.9, 1.0, 0.0),     # 消える
	])
	var ramp := GradientTexture1D.new()
	ramp.gradient = grad

	var pm := ParticleProcessMaterial.new()
	pm.emission_shape = ParticleProcessMaterial.EMISSION_SHAPE_BOX
	pm.emission_box_extents = Vector3(9.0, 2.5, 9.0)
	pm.direction = Vector3(0, 1, 0)
	pm.spread = 180.0
	pm.initial_velocity_min = 0.05
	pm.initial_velocity_max = 0.3
	pm.gravity = Vector3(0, 0.02, 0)
	pm.damping_min = 0.05
	pm.damping_max = 0.2
	pm.turbulence_enabled = true
	pm.turbulence_noise_strength = 0.4
	pm.turbulence_noise_scale = 2.5
	pm.scale_min = 0.5
	pm.scale_max = 1.2
	pm.color_ramp = ramp
	gp.process_material = pm

	var quad := QuadMesh.new()
	quad.size = Vector2(0.08, 0.08)
	var m := StandardMaterial3D.new()
	m.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	m.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
	m.blend_mode = BaseMaterial3D.BLEND_MODE_ADD
	m.billboard_mode = BaseMaterial3D.BILLBOARD_ENABLED
	m.vertex_color_use_as_albedo = true
	m.albedo_color = Color(1.8, 1.8, 1.8)   # 1 を超えさせて Glow に拾わせる
	quad.material = m
	gp.draw_pass_1 = quad
	return gp
