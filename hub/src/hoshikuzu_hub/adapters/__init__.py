"""アダプタの登録簿。新しい CLI（codex / gemini など）はここに足す（ACP に対応していれば `acp` のまま設定だけで足りる）。"""
from .acp import AcpAdapter
from .base import Adapter, AdapterError, Outcome, RunAdapter, TaskContext
from .claude_code import ClaudeCodeAdapter
from .mock import MockAdapter

ADAPTERS: dict[str, type[Adapter]] = {
    "mock": MockAdapter,
    "acp": AcpAdapter,
    "claude-code": ClaudeCodeAdapter,
}

__all__ = ["ADAPTERS", "Adapter", "AdapterError", "Outcome", "RunAdapter", "TaskContext"]
