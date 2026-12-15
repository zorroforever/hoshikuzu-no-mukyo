"""v3 の設定（[projects.<id>]・[heroines.<id>]）と、hub.example.toml の整合。"""
import tomllib
from pathlib import Path

import pytest

from hoshikuzu_hub.config import ConfigError, config_from_dict

EXAMPLE = Path(__file__).parent.parent / "hub.example.toml"


def test_projects_and_heroines_parse(tmp_path):
    cfg = config_from_dict(tmp_path, {
        "projects": {"hoshi": {"path": "~/work/星屑", "acceptance": "pytest -q", "base": "main"}, "b": {"path": "/x/y"}},
        "heroines": {"claude": {"agent": "mock"}}, "max_prompt_chars": 100, "idle_close_sec": 5,
        "question_timeout_sec": 7})
    assert cfg.projects["hoshi"]["name"] == "星屑" and cfg.projects["hoshi"]["base"] == "main"
    assert cfg.projects["hoshi"]["acceptance"] == "pytest -q" and cfg.projects["b"]["base"] == "HEAD"
    assert "~" not in cfg.projects["hoshi"]["path"]
    assert cfg.project("zzz") is None and cfg.project("b")["id"] == "b"
    assert cfg.heroines["pi"] == "mock" and cfg.max_prompt_chars == 100
    assert cfg.idle_close_sec == 5 and cfg.question_timeout_sec == 7


@pytest.mark.parametrize("raw", [
    {"projects": {"a": {}}},
    {"projects": {"../x": {"path": "/x"}}},
    {"heroines": {"claude": {"agent": "nope"}}},
])
def test_bad_config_is_rejected(tmp_path, raw):
    with pytest.raises(ConfigError):
        config_from_dict(tmp_path, raw)


def test_example_config_loads(tmp_path):
    raw = tomllib.loads(EXAMPLE.read_text(encoding="utf-8"))
    cfg = config_from_dict(tmp_path, raw)
    assert cfg.heroines["pi"] == "pi"
    pi = cfg.agents["pi"]
    assert pi["adapter"] == "acp" and "pi-acp" in " ".join(pi["command"] + pi.get("args", []))
    assert cfg.projects, "プロジェクトの例がある"
