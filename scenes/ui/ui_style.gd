extends RefCounted
## UI の見た目の共通部品（同梱フォントはプロジェクトのテーマで設定済み）。

const BOLD_FONT := preload("res://assets/fonts/MPLUSRounded1c-Bold.ttf")


static func panel_style(bg := Color(1, 1, 1, 0.92), border := Color(0.45, 0.4, 0.7), radius := 14) -> StyleBoxFlat:
	var sb := StyleBoxFlat.new()
	sb.bg_color = bg
	sb.border_color = border
	sb.set_border_width_all(3)
	sb.set_corner_radius_all(radius)
	sb.content_margin_left = 18
	sb.content_margin_right = 18
	sb.content_margin_top = 12
	sb.content_margin_bottom = 12
	sb.shadow_color = Color(0, 0, 0, 0.25)
	sb.shadow_size = 6
	return sb


static func panel(bg := Color(1, 1, 1, 0.92), border := Color(0.45, 0.4, 0.7)) -> PanelContainer:
	var p := PanelContainer.new()
	p.add_theme_stylebox_override("panel", panel_style(bg, border))
	return p


static func label(text := "", size := 20, color := Color(0.18, 0.15, 0.25), bold := false) -> Label:
	var l := Label.new()
	l.text = text
	l.add_theme_font_size_override("font_size", size)
	l.add_theme_color_override("font_color", color)
	if bold:
		l.add_theme_font_override("font", BOLD_FONT)
	return l


static func button(text: String, size := 20) -> Button:
	var b := Button.new()
	b.text = text
	b.add_theme_font_size_override("font_size", size)
	b.focus_mode = Control.FOCUS_ALL
	return b
