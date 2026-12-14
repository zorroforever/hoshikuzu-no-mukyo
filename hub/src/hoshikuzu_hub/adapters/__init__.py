"""アダプタの登録簿。新しい CLI（codex / gemini など）はここに足す。"""
from .base import Adapter, Outcome, TaskContext
from .claude_code import ClaudeCodeAdapter
from .mock import MockAdapter

ADAPTERS: dict[str, type[Adapter]] = {
    "mock": MockAdapter,
    "claude-code": ClaudeCodeAdapter,
}

__all__ = ["ADAPTERS", "Adapter", "Outcome", "TaskContext"]
