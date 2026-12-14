extends RefCounted
## AgentBridge のバックエンドの共通インターフェース。
##
## バックエンドはプロトコルの「行」（1行1JSON の文字列）を line_received で返し、
## AgentBridge が send() で渡す辞書（interrupt / cancel）を受け取る。
## 行の解釈は AgentBridge が一か所で行うので、どのバックエンドでも同じ経路を通る。
## フェーズ2では WebSocket で Agent Hub と話すバックエンドをここに足す。

## エージェント → ゲームの1行（未解釈の文字列）。
signal line_received(line: String)
## エージェントが終了した（exit_code はわからなければ -1）。
signal exited(exit_code: int)

var task_id: String = ""
var agent_id: String = ""


## 起動する。options: { fast: bool, step_seconds: float, extra_args: Array }
func start(_task_id: String, _agent_cfg: Dictionary, _params: Dictionary, _options: Dictionary) -> Error:
	return ERR_UNAVAILABLE


## ゲーム → エージェントの1メッセージを送る。
func send(_msg: Dictionary) -> void:
	pass


## いま interrupt / cancel を送れるか。
func can_send() -> bool:
	return is_alive()


## 毎フレーム AgentBridge から呼ばれる。ここで出力を読み、シグナルを出す。
func poll(_delta: float) -> void:
	pass


## grace 秒待っても終わらなければ強制終了する。
func stop(_grace_sec: float) -> void:
	kill()


## すぐに強制終了する。
func kill() -> void:
	pass


func is_alive() -> bool:
	return false


## 外部プロセスの pid。プロセスでないバックエンドは -1。
func get_pid() -> int:
	return -1


func backend_name() -> String:
	return "base"
