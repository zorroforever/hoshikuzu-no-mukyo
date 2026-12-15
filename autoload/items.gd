extends Node
## 道具のデータ（data/items.json）、道具屋での買い物、所持品の道具・巻物を使う処理。
## 持ち物そのものは GameState（items = 重ねて持つ道具の個数、scrolls = 1つずつ中身をもつ巻物）。
## ここは「どう増減させるか」を持つ。UI（ショップ・所持品・巻物を書く画面）は結果の理由を表示するだけ。
##
## 戻り値の Dictionary は { "ok": bool, "reason": 失敗の理由（成功なら ""）, ... }。

signal purchased(item_id: String, price: int)
signal scroll_written(scroll: Dictionary)
signal item_used(item_id: String)

const ITEMS_PATH := "res://data/items.json"
## 依頼の巻物に書ける本文の上限（文字数）。
const PROMPT_MAX_LENGTH := 4000
## 巻物の題名（本文の1行目から作る）の上限。超えたら切って「…」を足す。
const TITLE_MAX_LENGTH := 24
## 帰還の巻物の行き先（自宅1階の玄関の内側）。
const HOME_AREA := "home_interior"
const HOME_SPAWN := "door"

var defs: Dictionary = {}            # item_id -> 定義
var def_order: Array[String] = []    # json の並び
var shop_name := "道具屋"
var keeper_name := "店主"
var shop_stock: Array[String] = []   # 道具屋の品ぞろえ（item_id）


func _ready() -> void:
	load_defs()


func load_defs(path := ITEMS_PATH) -> bool:
	defs = {}
	def_order = []
	shop_stock = []
	var d: Variant = JSON.parse_string(FileAccess.get_file_as_string(path))
	if not (d is Dictionary):
		push_error("[Items] %s を読めません" % path)
		return false
	for it in d.get("items", []):
		if it is Dictionary and str(it.get("id", "")) != "":
			defs[str(it.id)] = it
			def_order.append(str(it.id))
	var shop: Dictionary = d.get("shop", {})
	shop_name = str(shop.get("name", shop_name))
	keeper_name = str(shop.get("keeper", keeper_name))
	for id in shop.get("stock", []):
		if defs.has(str(id)):
			shop_stock.append(str(id))
	return true


func get_def(item_id: String) -> Dictionary:
	return defs.get(item_id, {})


func item_name(item_id: String) -> String:
	return str(get_def(item_id).get("name", item_id))


func price_of(item_id: String) -> int:
	return int(get_def(item_id).get("price", 0))


func max_stack_of(item_id: String) -> int:
	return int(get_def(item_id).get("max_stack", GameState.MAX_STACK))


func count_of(item_id: String) -> int:
	return GameState.item_count(item_id)


# ---------------------------------------------------------------- 道具屋

## 買えない理由。買えるなら ""。
func buy_reason(item_id: String) -> String:
	if not (item_id in shop_stock):
		return "この店では売っていません。"
	var price := price_of(item_id)
	if GameState.gold < price:
		return "お金が足りません（あと %d G）。" % (price - GameState.gold)
	if count_of(item_id) >= max_stack_of(item_id):
		return "これ以上は持てません（%s は最大 %d 個）。" % [item_name(item_id), max_stack_of(item_id)]
	return ""


## 1つ買う。成功すると所持金が価格ぴったり減り、道具が1つ増える。
func buy(item_id: String) -> Dictionary:
	var reason := buy_reason(item_id)
	if reason != "":
		return {"ok": false, "reason": reason}
	var price := price_of(item_id)
	GameState.add_gold(-price)
	GameState.add_item(item_id, 1, max_stack_of(item_id))
	GameState.save_game()
	purchased.emit(item_id, price)
	return {"ok": true, "reason": "", "item_id": item_id, "price": price}


# ---------------------------------------------------------------- 所持品の一覧

## 所持品の一覧。道具（個数つき）→ 巻物（1つずつ）の順。
## 各要素: { key, item_id, name, count, scroll（巻物のみ）, description, usable }
func entries() -> Array[Dictionary]:
	var out: Array[Dictionary] = []
	var ids: Array[String] = def_order.duplicate()
	for id in GameState.items:
		if not (str(id) in ids):
			ids.append(str(id))   # 定義の無い道具もそのまま見せる
	for id in ids:
		var n := GameState.item_count(id)
		if n <= 0:
			continue
		var def := get_def(id)
		out.append({
			"key": "stack:" + id, "item_id": id, "name": item_name(id), "count": n,
			"description": str(def.get("description", "")), "usable": str(def.get("use", "")) != "",
		})
	for s in GameState.scrolls:
		var item_id := str(s.get("item_id", "request_scroll"))
		var title := str(s.get("title", ""))
		var label := item_name(item_id)
		out.append({
			"key": "scroll:" + str(s.id), "item_id": item_id, "name": "%s「%s」" % [label, title] if title != "" else label,
			"count": 1, "scroll": s, "description": str(get_def(item_id).get("description", "")), "usable": item_id == "result_scroll",
		})
	return out


# ---------------------------------------------------------------- 帰還の巻物

## 帰還の巻物を今使えない理由。使えるなら ""。
func return_reason() -> String:
	if GameState.item_count("return_scroll") <= 0:
		return "帰還の巻物を持っていません。"
	if EventBus.is_modal_open():
		return "会話中や画面を開いている間は使えません。"
	if SceneRouter.busy:
		return "移動中は使えません。"
	if SceneRouter.get_player() == null or SceneRouter.current_area_id == "":
		return "今は使えません。"
	if SceneRouter.current_area_id == HOME_AREA:
		return "もう自宅の中にいます。"
	return ""


## 帰還の巻物を1つ使って、自宅1階（玄関の内側）へ移動する（await できる）。
## 使えないときは何も消費しない。
func use_return_scroll() -> Dictionary:
	var reason := return_reason()
	if reason != "":
		EventBus.toast(reason)
		return {"ok": false, "reason": reason}
	GameState.remove_item("return_scroll", 1)
	GameState.save_game()
	var moved: bool = await SceneRouter.teleport_to(HOME_AREA, HOME_SPAWN)
	if not moved:
		GameState.add_item("return_scroll", 1, max_stack_of("return_scroll"))   # 動けなかったら返す
		GameState.save_game()
		return {"ok": false, "reason": "移動できませんでした。"}
	EventBus.toast("帰還の巻物を使った。自宅へ戻りました。")
	item_used.emit("return_scroll")
	return {"ok": true, "reason": ""}


# ---------------------------------------------------------------- 依頼の巻物を書く

## 白紙の巻物で依頼を書けない理由。書けるなら ""。
func write_reason() -> String:
	if GameState.item_count("blank_scroll") <= 0:
		return "白紙の巻物がありません。道具屋で買えます（%d G）。" % price_of("blank_scroll")
	if GameState.item_count("brush_ink") <= 0:
		return "筆と墨がありません。道具屋で買えます（%d G）。" % price_of("brush_ink")
	if GameState.scrolls.size() >= GameState.MAX_SCROLLS:
		return "巻物をこれ以上持てません。"
	return ""


## 本文を検証して整える。戻り値: { ok, prompt（整えた本文）, error }
static func validate_prompt(raw: String) -> Dictionary:
	var text := raw.replace("\r\n", "\n").replace("\r", "\n")
	text = _strip_edges(text)
	if text.is_empty():
		return {"ok": false, "prompt": "", "error": "依頼の内容を書いてください。"}
	for i in text.length():
		var c := text.unicode_at(i)
		if (c < 0x20 and c != 0x0a and c != 0x09) or c == 0x7f:
			return {"ok": false, "prompt": text, "error": "使えない文字が含まれています。"}
	if text.length() > PROMPT_MAX_LENGTH:
		return {"ok": false, "prompt": text, "error": "長すぎます（%d / %d 文字）。" % [text.length(), PROMPT_MAX_LENGTH]}
	return {"ok": true, "prompt": text, "error": ""}


## 前後の空白・改行（全角スペースを含む）を削る。
static func _strip_edges(s: String) -> String:
	var spaces := [0x20, 0x09, 0x0a, 0x0d, 0x3000, 0xa0]
	var start := 0
	var end := s.length()
	while start < end and s.unicode_at(start) in spaces:
		start += 1
	while end > start and s.unicode_at(end - 1) in spaces:
		end -= 1
	return s.substr(start, end - start)


## 本文の1行目（空行は飛ばす）から題名を作る。長ければ切って「…」を足す。
static func make_title(prompt: String) -> String:
	for line in prompt.split("\n"):
		var t := _strip_edges(line)
		if t != "":
			return t.substr(0, TITLE_MAX_LENGTH) + "…" if t.length() > TITLE_MAX_LENGTH else t
	return "（題なし）"


## 依頼の巻物を作る。白紙の巻物1枚と筆と墨1つを消費する。
## どれかが欠けているか本文が不正なら、何も消費しない。
func write_request_scroll(raw_prompt: String) -> Dictionary:
	var reason := write_reason()
	if reason != "":
		return {"ok": false, "reason": reason}
	var v := validate_prompt(raw_prompt)
	if not v.ok:
		return {"ok": false, "reason": str(v.error)}
	GameState.remove_item("blank_scroll", 1)
	GameState.remove_item("brush_ink", 1)
	var scroll := GameState.add_scroll({
		"item_id": "request_scroll",
		"title": make_title(v.prompt),
		"prompt": v.prompt,
		"created_at": int(Time.get_unix_time_from_system()),
	})
	GameState.save_game()
	EventBus.toast("依頼の巻物ができました：%s" % scroll.title)
	scroll_written.emit(scroll)
	return {"ok": true, "reason": "", "scroll": scroll}


## 白紙の巻物を使う：書く画面を開き、確定されたら依頼の巻物にする（await できる）。
## キャンセルなら何も消費しない（cancelled: true）。
func use_blank_scroll(ui: Node) -> Dictionary:
	var reason := write_reason()
	if reason != "":
		EventBus.toast(reason)
		return {"ok": false, "reason": reason}
	var text: String = await ui.scroll_writer.ask()
	if text == "":
		return {"ok": false, "reason": "", "cancelled": true}
	var r := write_request_scroll(text)
	if not r.ok:
		EventBus.toast(str(r.reason))
	return r


## 所持品の道具を使う（item_id の定義の use に応じて振り分ける）。
func use_stack(item_id: String, ui: Node) -> Dictionary:
	match str(get_def(item_id).get("use", "")):
		"return_home":
			return await use_return_scroll()
		"write_request":
			return await use_blank_scroll(ui)
	return {"ok": false, "reason": "これは使えません。"}
