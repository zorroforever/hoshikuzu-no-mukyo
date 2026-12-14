extends Node
## グローバルシグナルの中継所。
## ノード同士が直接参照しあわずに済むよう、横断的なイベントはここを通す。

## 画面上部に短いお知らせを出す。
signal toast_requested(text: String)
## 調べる・話すなどの操作ヒント（空文字で消す）。
signal interact_prompt_changed(text: String)
## NPC やエージェントの発話を HUD のログに流す。
signal log_message(speaker: String, text: String)
## GameState のフラグが変わった。
signal flag_changed(flag: String, value: Variant)
## モーダル UI（会話・名前入力・掲示板・チャット）の開閉。
signal modal_changed(open: bool)

var _modal_owners: Array[Object] = []


func toast(text: String) -> void:
	toast_requested.emit(text)


func log_line(speaker: String, text: String) -> void:
	log_message.emit(speaker, text)


## モーダル UI が開いたときに呼ぶ。開いている間プレイヤーは動かない。
func push_modal(owner: Object) -> void:
	if owner in _modal_owners:
		return
	_modal_owners.append(owner)
	if _modal_owners.size() == 1:
		modal_changed.emit(true)


func pop_modal(owner: Object) -> void:
	if not (owner in _modal_owners):
		return
	_modal_owners.erase(owner)
	if _modal_owners.is_empty():
		modal_changed.emit(false)


func is_modal_open() -> bool:
	# 解放済みのオーナーが残っていたら掃除する
	for o in _modal_owners.duplicate():
		if not is_instance_valid(o):
			_modal_owners.erase(o)
	return not _modal_owners.is_empty()


func clear_modals() -> void:
	var was_open := not _modal_owners.is_empty()
	_modal_owners.clear()
	if was_open:
		modal_changed.emit(false)
