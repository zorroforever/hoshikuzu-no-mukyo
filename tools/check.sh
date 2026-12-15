#!/usr/bin/env bash
# 星屑夢境 受け入れゲート。
#   GODOT=/path/to/godot bash tools/check.sh
#
# 1. mock_agent.py の構文とプロトコル出力
# 2. ヘッドレスでインポート
# 3. 全スクリプト・シーンの読み込み（パースエラー検出）
# 4. Hub（hub/、mock アダプタ）の pytest
# 5. ヘッドレステスト（tests/run_tests.tscn）。Hub を一時的に起動して結合テストも走らせる
# 6. main.tscn を数百フレーム動かすスモークテスト
# Hub の部分には uv が要る（無ければ HOSHIKUZU_SKIP_HUB=1 で省略できる）。
#
# Godot はスクリプトエラーがあっても exit 0 で終わることがあるので、
# 各ステップの出力を grep してエラーが1つでもあれば失敗にする。
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
GODOT="${GODOT:-godot}"
PYTHON="${PYTHON:-python3}"
LOG_DIR="${CHECK_LOG_DIR:-$(mktemp -d -t hoshikuzu-check.XXXXXX)}"
mkdir -p "$LOG_DIR"

# エラーとみなす出力（WARNING は許容）
ERR_RE='SCRIPT ERROR|Parse Error|Compile Error|^ERROR|[^_]ERROR:|Failed to load|Invalid (call|get|set|access|assignment|operands)|Nonexistent function|Attempt to call|leaked at exit|still in use at exit|Segmentation|Aborted|Unicode parsing error'

fail=0

run_step() {
	local name="$1" limit="$2"
	shift 2
	local log="$LOG_DIR/$name.log"
	printf '== %-10s ' "$name"
	local start=$SECONDS
	timeout "$limit" "$@" >"$log" 2>&1
	local code=$?
	local took=$((SECONDS - start))
	if [ "$code" -ne 0 ]; then
		echo "FAIL (exit $code, ${took}s)  log: $log"
		tail -n 60 "$log" | sed 's/^/   | /'
		fail=1
		return 1
	fi
	if grep -E -q "$ERR_RE" "$log"; then
		echo "FAIL (errors in output, ${took}s)  log: $log"
		grep -E -n -A4 "$ERR_RE" "$log" | head -n 80 | sed 's/^/   | /'
		fail=1
		return 1
	fi
	echo "ok (${took}s)"
	return 0
}

if ! command -v "$GODOT" >/dev/null 2>&1 && [ ! -x "$GODOT" ]; then
	echo "Godot が見つかりません: GODOT=$GODOT"
	echo "README.md の「Godot の入手」を参照してください。"
	exit 2
fi
echo "Godot : $("$GODOT" --version 2>/dev/null | tail -n 1)"
echo "Python: $($PYTHON --version 2>&1)"
echo "Logs  : $LOG_DIR"

# 1. mock_agent.py
run_step mock_agent 60 bash -c '
	set -e
	"$0" -m py_compile tools/mock_agent.py
	out=$(printf "%s\n" "{\"type\":\"interrupt\",\"task_id\":\"chk\",\"text\":\"テスト\"}" "壊れた行" | "$0" tools/mock_agent.py --task-id chk --fast)
	printf "%s\n" "$out" | "$0" -c "
import json, sys
lines = [json.loads(l) for l in sys.stdin if l.strip()]
types = [l[\"type\"] for l in lines]
assert types[0] == \"started\", types
assert \"progress\" in types and \"say\" in types, types
assert lines[-1][\"type\"] == \"result\" and lines[-1][\"status\"] == \"success\", lines[-1]
assert all(l[\"task_id\"] == \"chk\" for l in lines)
assert any(\"テスト\" in l.get(\"text\", \"\") for l in lines if l[\"type\"] == \"say\"), \"interrupt reply missing\"
print(\"mock_agent ok:\", len(lines), \"lines\")
"
' "$PYTHON" || true

# 2. インポート
# クローン直後（.godot/imported が無い）は、インポートが終わる前に既定テーマがフォントを読もうとして
# エラーを出す。その場合は先に1回インポートしてキャッシュを作り（出力は見ない）、2回目の出力を検査する。
if [ ! -d "$ROOT/.godot/imported" ]; then
	echo "== (warm-up) .godot/imported が無いので、先にインポートしてキャッシュを作ります"
	timeout 600 "$GODOT" --headless --path "$ROOT" --import >"$LOG_DIR/import-warmup.log" 2>&1 || true
fi
run_step import 600 "$GODOT" --headless --path "$ROOT" --import || true

# 3. 全スクリプトの読み込み
run_step load_all 300 "$GODOT" --headless --path "$ROOT" res://tests/load_all_scripts.tscn || true

# uv を探す
UV="${UV:-}"
if [ -z "$UV" ]; then
	if command -v uv >/dev/null 2>&1; then UV="$(command -v uv)"; elif [ -x "$HOME/.local/bin/uv" ]; then UV="$HOME/.local/bin/uv"; fi
fi

if [ "${HOSHIKUZU_SKIP_HUB:-}" = "1" ]; then
	echo "== hub        skipped (HOSHIKUZU_SKIP_HUB=1)"
	# 4. 5. Hub なしでヘッドレステスト（Hub の結合テストは SKIP になる）
	TEST_CMD=("$GODOT" --headless --path "$ROOT" res://tests/run_tests.tscn -- --save=user://check_test_save.json)
elif [ -z "$UV" ]; then
	echo "== hub        FAIL: uv が見つかりません（https://docs.astral.sh/uv/ 。Hub 抜きなら HOSHIKUZU_SKIP_HUB=1）"
	fail=1
	TEST_CMD=()
else
	# 4. Hub の pytest
	run_step hub_pytest 600 bash -c 'cd "$0/hub" && "$1" run pytest -q' "$ROOT" "$UV" || true
	# 5. 一時的な Hub を起動して、そのあいだヘッドレステストを走らせる
	TEST_CMD=("$UV" run --project "$ROOT/hub" python "$ROOT/hub/tools/run_with_hub.py" -- \
		"$GODOT" --headless --path "$ROOT" res://tests/run_tests.tscn -- --save=user://check_test_save.json)
fi

if [ ${#TEST_CMD[@]} -gt 0 ] && run_step tests 900 "${TEST_CMD[@]}"; then
	if grep -q "SKIP:" "$LOG_DIR/tests.log" && [ "${HOSHIKUZU_SKIP_HUB:-}" != "1" ]; then
		echo "   tests: Hub のテストが SKIP されました（Hub が起動していません）"
		fail=1
	elif ! grep -q "ALL TESTS PASSED" "$LOG_DIR/tests.log"; then
		echo "   tests: 'ALL TESTS PASSED' が出力されていません"
		fail=1
	else
		grep -E "^  (ok|FAIL) " "$LOG_DIR/tests.log" | sed 's/^/   /'
		grep "ALL TESTS PASSED" "$LOG_DIR/tests.log" | sed 's/^/   /'
	fi
fi

# 6. main.tscn のスモーク（600 フレーム）
run_step smoke 300 "$GODOT" --headless --path "$ROOT" --quit-after 600 res://scenes/main.tscn -- --new-game --save=user://check_smoke_save.json || true

echo
if [ "$fail" -ne 0 ]; then
	echo "CHECK FAILED  (logs: $LOG_DIR)"
	exit 1
fi
echo "CHECK PASSED"
exit 0
