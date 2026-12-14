"""`hoshikuzu-hub` コマンド。"""
from __future__ import annotations

import argparse
import asyncio
import logging
import signal
import sys
from pathlib import Path

from . import __version__
from .config import ConfigError, default_data_dir, load_config
from .server import Hub


def _setup_logging(data_dir: Path, verbose: bool) -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
        except (AttributeError, ValueError):
            pass
    (data_dir / "logs").mkdir(parents=True, exist_ok=True)
    fmt = logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s")
    root = logging.getLogger()
    root.setLevel(logging.DEBUG if verbose else logging.INFO)
    h1 = logging.StreamHandler(sys.stderr)
    h1.setFormatter(fmt)
    h2 = logging.FileHandler(data_dir / "logs" / "hub.log", encoding="utf-8")
    h2.setFormatter(fmt)
    root.addHandler(h1)
    root.addHandler(h2)
    logging.getLogger("websockets").setLevel(logging.WARNING)


async def _serve(hub: Hub) -> None:
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    if sys.platform != "win32":
        for sig in (signal.SIGTERM, signal.SIGINT):
            loop.add_signal_handler(sig, stop.set)
    else:
        # Ctrl+C は KeyboardInterrupt（asyncio.run が _serve を取り消す）。Ctrl+Break もここで止める
        signal.signal(signal.SIGBREAK, lambda *_: loop.call_soon_threadsafe(stop.set))
    await hub.start()
    try:
        await stop.wait()
    finally:
        await hub.stop(graceful=True)


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(prog="hoshikuzu-hub", description="星屑夢境 Agent Hub")
    ap.add_argument("--data-dir", type=Path, default=None,
                    help=f"データディレクトリ（既定 {default_data_dir()}、環境変数 HOSHIKUZU_HUB_DIR でも可）")
    ap.add_argument("--config", type=Path, default=None, help="設定ファイル（既定 <data-dir>/hub.toml）")
    ap.add_argument("--host", default=None, help="待ち受けるアドレス（既定 127.0.0.1）")
    ap.add_argument("--port", type=int, default=None, help="ポート（既定 8765）")
    ap.add_argument("--verbose", action="store_true")
    ap.add_argument("--version", action="version", version=__version__)
    args = ap.parse_args(argv)
    data_dir = args.data_dir or default_data_dir()
    overrides = {}
    if args.host:
        overrides["host"] = args.host
    if args.port is not None:
        overrides["port"] = args.port
    try:
        cfg = load_config(data_dir, args.config, overrides)
    except ConfigError as e:
        sys.exit(f"設定エラー: {e}")
    _setup_logging(cfg.data_dir, args.verbose)
    if cfg.host not in ("127.0.0.1", "localhost", "::1"):
        logging.warning("127.0.0.1 以外（%s）で待ち受けます。同じネットワークの他の機器から接続できます。", cfg.host)
    hub = Hub(cfg)
    try:
        asyncio.run(_serve(hub))
    except KeyboardInterrupt:
        # Windows の Ctrl+C。asyncio.run が _serve を取り消し、finally で hub.stop() 済み
        pass


if __name__ == "__main__":
    main()
