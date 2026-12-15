shader_type spatial;
// 絵本・アニメ調のトゥーン。スペキュラー（テカリ）なし、影はランプで柔らかく階調化、淡いパステルのリムライト付き。
// ChibiBuilder.mat() が ShaderMaterial として作り、パラメータを渡す。
render_mode specular_disabled, cull_back;

group_uniforms base;
uniform vec4 albedo : source_color = vec4(1.0);
uniform sampler2D albedo_texture : source_color, hint_default_white, filter_linear_mipmap, repeat_enable;
uniform vec2 uv_scale = vec2(1.0);

group_uniforms shading;
uniform vec4 shadow_color : source_color = vec4(0.78, 0.74, 0.95, 1.0);   // 影側に混ぜる淡い寒色
uniform float ramp_center : hint_range(-1.0, 1.0) = 0.05;                  // 明暗の境目（N·L）
uniform float ramp_softness : hint_range(0.01, 1.0) = 0.28;                // 境目のやわらかさ
uniform int ramp_steps : hint_range(1, 4) = 2;                            // 1 = なめらか、2 以上 = 段階

group_uniforms rim;
uniform vec4 rim_color : source_color = vec4(1.0, 0.86, 0.93, 1.0);       // 淡いピンク
uniform float rim_strength : hint_range(0.0, 2.0) = 0.45;
uniform float rim_power : hint_range(0.5, 8.0) = 2.6;
uniform float rim_softness : hint_range(0.01, 1.0) = 0.35;

void fragment() {
	vec4 tex = texture(albedo_texture, UV * uv_scale);
	ALBEDO = albedo.rgb * tex.rgb;
	// ALPHA は書かない：書くと透明パイプラインに回り、深度（DOF・SSAO）と描画順が崩れる
	ROUGHNESS = 1.0;
	SPECULAR = 0.0;
	METALLIC = 0.0;
	// リムライト：縁をふんわり淡い色で持ち上げる
	float fres = pow(1.0 - clamp(dot(normalize(NORMAL), normalize(VIEW)), 0.0, 1.0), rim_power);
	float rim = smoothstep(0.0, rim_softness, fres);
	EMISSION += rim_color.rgb * rim * rim_strength * 0.5;
}

void light() {
	float ndl = dot(NORMAL, LIGHT);
	float t = smoothstep(ramp_center - ramp_softness, ramp_center + ramp_softness, ndl);
	if (ramp_steps > 1) {
		// 段階に丸め、段の境目だけ smoothstep でぼかす
		float x = t * float(ramp_steps);
		t = (floor(x) + smoothstep(0.35, 0.65, fract(x))) / float(ramp_steps);
	}
	if (LIGHT_IS_DIRECTIONAL) {
		// 太陽：ATTENUATION は影だけ。影側にも淡い寒色を残す
		float lit = clamp(t * ATTENUATION, 0.0, 1.0);
		vec3 tone = mix(shadow_color.rgb * 0.55, vec3(1.0), lit);
		DIFFUSE_LIGHT += LIGHT_COLOR * tone / PI;
	} else {
		// 点光源など：距離の減衰ごと掛ける（届かない所まで照らさない）
		vec3 tone = mix(shadow_color.rgb * 0.55, vec3(1.0), t);
		DIFFUSE_LIGHT += LIGHT_COLOR * tone * ATTENUATION / PI;
	}
}
