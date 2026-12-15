extends Node
## Agent Hub への WebSocket 接続（1本）。プロトコルは docs/agent-protocol.md（v2 と v3）。
## 既定は v3（開発の委託）。従来の v2 の流れを試すテストだけが protocol = 2 にする。
##
## - 既定は ws://127.0.0.1:8765。token は Hub のデータディレクトリの token ファイルから読む。
## - 上書きの優先順位：起動引数（--hub-url= / --hub-token-file=）> user://hub.cfg の [hub] url / token_file > 既定。
## - 切れたら間隔を空けて再接続する（指数バックオフ）。すべて _process のポーリングで、フレームを止めない。
## - メッセージの解釈は AgentBridge が行う。ここは輸送と状態（接続中／未接続／認証失敗）だけ。
## - token は一度もログやトーストに出さない。

signal state_changed(state: int)
## welcome を受けた（Hub 側のクエストとエージェント）。
signal welcomed(quests: Array, agents: Array)
## snapshot を受けた。この直後に CONNECTED になる。
signal snapshot_received(tasks: Array)
## started / progress / say / result（v1 と同じ形、task_id つき）。
signal event_received(msg: Dictionary)
signal approval_requested(msg: Dictionary)
## v3：ヒロインからの質問（approval / permission / clarify）。
signal question_received(msg: Dictionary)
## v3：成果が出てレビュー待ちになった。
signal result_ready_received(msg: Dictionary)
## v3：対話ログ（history の答え）。
signal history_received(msg: Dictionary)
## task_id つきの error（要求が受け付けられなかった）。
signal error_received(msg: Dictionary)

enum State { DISABLED, DISCONNECTED, CONNECTING, AUTHENTICATING, CONNECTED, AUTH_FAILED }

const DEFAULT_URL := "ws://127.0.0.1:8765"
const PROTOCOL := 3
const CONFIG_PATH := "user://hub.cfg"
const CLOSE_AUTH_FAILED := 4003
const CONNECT_TIMEOUT_SEC := 8.0

## hello で名乗るプロトコル版。
var protocol := PROTOCOL
var url := DEFAULT_URL
var token_file := ""
var state: int = State.DISABLED
## 状態の補足（例：token を読めない理由）。UI に出す。
var detail := ""
var reconnect_min_sec := 1.0
var reconnect_max_sec := 15.0
## true のとき ack を送らない（再起動をまたいだ二重付与のテスト用）。
var suppress_ack := false

var hub_quests: Array = []
var hub_agents: Array = []
var last_snapshot: Array = []
## v3 の welcome：許可リストのプロジェクト [{id, name}]、ヒロイン→エージェント [{id, agent}]、上限。
var projects: Array = []
var heroines: Array = []
var limits: Dictionary = {}

var _ws: WebSocketPeer = null
var _active := false           # ソケットを持っている（接続試行中を含む）
var _wait := 0.0               # 次の接続試行までの待ち
var _delay := 1.0
var _hello_sent := false
var _error_before_welcome := false
var _connecting_for := 0.0
var _enabled := false


func _ready() -> void:
	_load_settings()
	if "--no-hub" in OS.get_cmdline_user_args():
		_set_state(State.DISABLED)
		return
	start()


## 設定を読む（起動引数 > user://hub.cfg > 既定）。
func _load_settings() -> void:
	url = DEFAULT_URL
	token_file = default_token_file()
	var cfg := ConfigFile.new()
	if cfg.load(CONFIG_PATH) == OK:
		url = str(cfg.get_value("hub", "url", url))
		token_file = str(cfg.get_value("hub", "token_file", token_file))
	for a in OS.get_cmdline_user_args():
		if a.begins_with("--hub-url="):
			url = a.substr("--hub-url=".length())
		elif a.begins_with("--hub-token-file="):
			token_file = a.substr("--hub-token-file=".length())


## Hub の既定のデータディレクトリの token（Windows は %APPDATA%\hoshikuzu\hub\token、それ以外は XDG）。
static func default_token_file() -> String:
	var dir := OS.get_environment("HOSHIKUZU_HUB_DIR")
	if dir == "":
		if OS.get_name() == "Windows":
			var appdata := OS.get_environment("APPDATA")
			if appdata == "":
				appdata = OS.get_environment("USERPROFILE") + "/AppData/Roaming"
			dir = appdata + "/hoshikuzu/hub"
		else:
			var xdg := OS.get_environment("XDG_DATA_HOME")
			if xdg == "":
				xdg = OS.get_environment("HOME") + "/.local/share"
			dir = xdg + "/hoshikuzu/hub"
	return dir.replace("\\", "/") + "/token"


## ユーザー設定ファイルに保存する（次回起動から有効）。
func save_settings() -> void:
	var cfg := ConfigFile.new()
	cfg.set_value("hub", "url", url)
	cfg.set_value("hub", "token_file", token_file)
	cfg.save(CONFIG_PATH)


## アドレスと token の場所を変える（接続中なら切って再接続する）。
func configure(new_url: String, new_token_file: String) -> void:
	url = new_url
	token_file = new_token_file
	if _enabled:
		_close_socket()
		_wait = 0.0
		_delay = reconnect_min_sec
		_set_state(State.DISCONNECTED)


func start() -> void:
	_enabled = true
	_delay = reconnect_min_sec
	_wait = 0.0
	if state == State.DISABLED:
		_set_state(State.DISCONNECTED)


func stop() -> void:
	_enabled = false
	_close_socket()
	_set_state(State.DISABLED)


## 接続を強制的に切る（テスト用。すぐ再接続を試みる）。
func drop_connection() -> void:
	_close_socket()
	_wait = 0.0
	if _enabled:
		_set_state(State.DISCONNECTED)


func is_ready() -> bool:
	return state == State.CONNECTED


static func state_text(s: int) -> String:
	match s:
		State.DISABLED: return "無効"
		State.CONNECTING, State.AUTHENTICATING: return "接続中…"
		State.CONNECTED: return "接続中"
		State.AUTH_FAILED: return "認証失敗"
		_: return "未接続"


## HUD に出す1行。
func status_text() -> String:
	var t := "Hub：" + state_text(state)
	if detail != "" and state != State.CONNECTED:
		t += "（%s）" % detail
	return t


# ---------------------------------------------------------------- 送信

func send_json(msg: Dictionary) -> int:
	if _ws == null or _ws.get_ready_state() != WebSocketPeer.STATE_OPEN or not _hello_sent:
		return ERR_UNAVAILABLE
	return _ws.send_text(JSON.stringify(msg))


## 担当（ヒロイン）が Hub に載っているか（v3 の welcome）。
func has_heroine(heroine_id: String) -> bool:
	for h in heroines:
		if h is Dictionary and str(h.get("id", "")) == heroine_id:
			return true
	return false


func ack(task_id: String) -> void:
	if suppress_ack:
		return
	send_json({"type": "ack", "task_id": task_id})


# ---------------------------------------------------------------- 接続

func _set_state(s: int, new_detail := "") -> void:
	var changed := s != state or new_detail != detail
	state = s
	detail = new_detail
	if changed:
		state_changed.emit(s)


func _close_socket() -> void:
	if _ws != null:
		_ws.close()
	_ws = null
	_active = false
	_hello_sent = false


func _read_token() -> String:
	if not FileAccess.file_exists(token_file):
		return ""
	return FileAccess.get_file_as_string(token_file).strip_edges()


func _schedule_retry(auth_failed := false) -> void:
	_wait = reconnect_max_sec if auth_failed else _delay
	_delay = minf(_delay * 2.0, reconnect_max_sec)


func _begin_connect() -> void:
	var token := _read_token()
	if token == "":
		_set_state(State.DISCONNECTED, "token を読めません")
		_schedule_retry()
		return
	_ws = WebSocketPeer.new()
	_ws.inbound_buffer_size = 1 << 20
	_ws.outbound_buffer_size = 1 << 18
	_ws.max_queued_packets = 4096
	var err := _ws.connect_to_url(url)
	if err != OK:
		_ws = null
		_set_state(State.DISCONNECTED, "アドレスが正しくありません")
		_schedule_retry()
		return
	_active = true
	_hello_sent = false
	_error_before_welcome = false
	_connecting_for = 0.0
	_set_state(State.CONNECTING)


func _process(delta: float) -> void:
	if not _enabled:
		return
	if not _active:
		_wait -= delta
		if _wait <= 0.0:
			_begin_connect()
		return
	_ws.poll()
	match _ws.get_ready_state():
		WebSocketPeer.STATE_CONNECTING:
			_connecting_for += delta
			if _connecting_for > CONNECT_TIMEOUT_SEC:
				_close_socket()
				_set_state(State.DISCONNECTED, "接続がタイムアウトしました")
				_schedule_retry()
		WebSocketPeer.STATE_OPEN:
			if not _hello_sent:
				_send_hello()
			while _ws != null and _ws.get_available_packet_count() > 0:
				var text := _ws.get_packet().get_string_from_utf8()
				_on_text(text)
		WebSocketPeer.STATE_CLOSED:
			_on_closed(_ws.get_close_code())


func _send_hello() -> void:
	var token := _read_token()
	_hello_sent = true
	_set_state(State.AUTHENTICATING)
	_ws.send_text(JSON.stringify({"type": "hello", "protocol": protocol, "token": token, "client": "hoshikuzu-game"}))


func _on_closed(code: int) -> void:
	var was_connected := state == State.CONNECTED
	var rejected := code == CLOSE_AUTH_FAILED or (_error_before_welcome and state != State.CONNECTED)
	_ws = null
	_active = false
	_hello_sent = false
	if rejected:
		_set_state(State.AUTH_FAILED, "token が違います")
		_schedule_retry(true)
	else:
		var why := "" if was_connected else ("Hub に接続できません" if state == State.CONNECTING else "")
		_set_state(State.DISCONNECTED, why)
		if was_connected:
			_delay = reconnect_min_sec
		_schedule_retry()


func _on_text(text: String) -> void:
	var json := JSON.new()
	if json.parse(text) != OK or not (json.data is Dictionary) or not (json.data.get("type") is String):
		push_warning("[HubClient] 壊れたメッセージを無視しました")
		return
	var msg: Dictionary = json.data
	match str(msg.type):
		"welcome":
			hub_quests = msg.get("quests", []) if msg.get("quests") is Array else []
			hub_agents = msg.get("agents", []) if msg.get("agents") is Array else []
			projects = msg.get("projects", []) if msg.get("projects") is Array else []
			heroines = msg.get("heroines", []) if msg.get("heroines") is Array else []
			limits = msg.get("limits", {}) if msg.get("limits") is Dictionary else {}
			welcomed.emit(hub_quests, hub_agents)
		"snapshot":
			last_snapshot = msg.get("tasks", []) if msg.get("tasks") is Array else []
			snapshot_received.emit(last_snapshot)
			_delay = reconnect_min_sec
			_set_state(State.CONNECTED)
		"started", "progress", "say", "result":
			event_received.emit(msg)
		"approval_request":
			approval_requested.emit(msg)
		"question":
			question_received.emit(msg)
		"result_ready":
			result_ready_received.emit(msg)
		"history_result":
			history_received.emit(msg)
		"error":
			if state != State.CONNECTED:
				_error_before_welcome = true  # hello の拒否。状態は認証失敗として出す
			else:
				var m := str(msg.get("message", ""))
				EventBus.toast("Hub：%s" % m)
				if str(msg.get("task_id", "")) != "":
					error_received.emit(msg)
		_:
			pass  # 知らない type は無視する
