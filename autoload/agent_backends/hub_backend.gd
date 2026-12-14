extends "res://autoload/agent_backends/agent_backend.gd"
## Agent Hub（WebSocket）で動くバックエンド。HubClient の1本の接続を通して submit / interrupt / cancel を送り、
## Hub からのイベントは AgentBridge が deliver() に渡してくる。deliver() は v1 と同じ「1行1JSON」にして
## line_received で返すので、解釈経路（parse_line → handle_event）は他のバックエンドと同じ。
##
## 他のバックエンドと違い、ゲームが終了・切断しても Hub 側の作業は続く（正は Hub）。
## だから kill() は Hub のタスクを止めない。止めるのは cancel メッセージだけ。

var _alive := false


func backend_name() -> String:
	return "hub"


## options: { hub_quest_id: String, hub_agent: String }
func start(p_task_id: String, agent_cfg: Dictionary, params: Dictionary, options: Dictionary) -> Error:
	task_id = p_task_id
	agent_id = str(agent_cfg.get("id", "hub"))
	if not HubClient.is_ready():
		return ERR_UNAVAILABLE
	var msg := {
		"type": "submit", "task_id": task_id,
		"quest_id": str(options.get("hub_quest_id", "")),
		"agent": str(options.get("hub_agent", "")),
		"params": params,
	}
	if HubClient.send_json(msg) != OK:
		return ERR_CANT_CREATE
	_alive = true
	return OK


## Hub に既にあるタスクを引き継ぐ（ゲームの再起動後など）。
func adopt(p_task_id: String, p_agent: String) -> void:
	task_id = p_task_id
	agent_id = p_agent
	_alive = true


func send(msg: Dictionary) -> void:
	if _alive:
		HubClient.send_json(msg)


func can_send() -> bool:
	return _alive and HubClient.is_ready()


## AgentBridge から。Hub のイベントを1行にして流す。result が出たら終わり。
func deliver(msg: Dictionary) -> void:
	if not _alive:
		return
	var m := msg.duplicate()
	m["task_id"] = task_id
	line_received.emit(JSON.stringify(m))
	if str(msg.get("type", "")) == "result":
		_alive = false


func stop(_grace_sec: float) -> void:
	pass  # 止めるのは cancel メッセージ。プロセスは Hub のもの


func kill() -> void:
	_alive = false  # ゲーム側の後始末だけ。Hub のタスクは止めない


func is_alive() -> bool:
	return _alive
