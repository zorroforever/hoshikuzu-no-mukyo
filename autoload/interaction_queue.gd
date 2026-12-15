extends RefCounted
## NPC から話しかける会話の順番待ち（InteractionQueue）。会話は同時に1つだけ。
## 優先度は質問（ask：CLI が止まって待っている）が納品（deliver）より高く、同じなら先に並んだ順。
## プレイヤーが別の会話やメニューの最中（can_start が false）なら、順番は誰にも渡さず待たせる。

const PRIORITY := {"ask": 2, "deliver": 1}

var current: Dictionary = {}          # 今の順番 { id, kind }（無ければ空）
var _pending: Array[Dictionary] = []  # { id, kind, seq }
var _seq := 0


func priority_of(kind: String) -> int:
	return int(PRIORITY.get(kind, 0))


func has(id: String) -> bool:
	return _index_of(id) >= 0


func is_busy() -> bool:
	return not current.is_empty()


func current_id() -> String:
	return str(current.get("id", ""))


## 順番待ちに並ぶ。すでに並んでいれば種類だけ更新する（並んだ順は保つ）。今の順番の人は並べない。
func request(id: String, kind: String) -> bool:
	if id == "" or current_id() == id:
		return false
	var i := _index_of(id)
	if i >= 0:
		_pending[i]["kind"] = kind
		return true
	_seq += 1
	_pending.append({"id": id, "kind": kind, "seq": _seq})
	return true


func cancel(id: String) -> void:
	var i := _index_of(id)
	if i >= 0:
		_pending.remove_at(i)
	if current_id() == id:
		current = {}


## 順番を渡す相手の並び（優先度が高い順、同じなら並んだ順）。
func pending_ids() -> Array:
	var sorted := _pending.duplicate()
	sorted.sort_custom(func(x: Dictionary, y: Dictionary) -> bool:
		var px := priority_of(str(x.kind))
		var py := priority_of(str(y.kind))
		return px > py if px != py else int(x.seq) < int(y.seq))
	var ids := []
	for e in sorted:
		ids.append(e.id)
	return ids


## 順番を1人に渡す。can_start が false か、すでに誰かが会話中なら何も渡さない（空を返す）。
## eligible（id -> bool）が false の人は飛ばす（近くにいない人など）。
func grant(can_start: bool, eligible: Callable = Callable()) -> Dictionary:
	if not can_start or is_busy():
		return {}
	for id in pending_ids():
		if eligible.is_valid() and not bool(eligible.call(id)):
			continue
		var i := _index_of(id)
		current = {"id": id, "kind": _pending[i].kind}
		_pending.remove_at(i)
		return current
	return {}


## 会話が終わった。
func release(id: String) -> void:
	if current_id() == id:
		current = {}


func clear() -> void:
	current = {}
	_pending.clear()


func _index_of(id: String) -> int:
	for i in _pending.size():
		if _pending[i].id == id:
			return i
	return -1
