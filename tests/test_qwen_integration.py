"""Tests for Qwen model integration with Alibaba Model Studio best practices.

Based on Alibaba Model Studio API best practices 2026:
- Authentication via environment variables
- Rate limiting/retry logic is covered at the retry helper boundary
- Async completion and completion parameter policy
"""

import pytest
from unittest.mock import patch, AsyncMock

from src.ai.agents.collector import collect_claims
from src.ai.agents.narrator import narrate_cluster
from src.ai.utils import get_llm_config


# Test Configuration
VALID_MODEL = "qwen-plus"
VALID_BASE_URL = "https://dashscope-intl.aliyuncs.com/compatible-mode/v1"
VALID_API_KEY = "sk-test-key-12345"


def _set_llm_env(monkeypatch, *, api_key: str = VALID_API_KEY) -> None:
    monkeypatch.setenv("LLM_API_KEY", api_key)
    monkeypatch.setenv("LLM_MODEL", VALID_MODEL)
    monkeypatch.setenv("LLM_BASE_URL", VALID_BASE_URL)


class TestQwenConfiguration:
    """Test Qwen model configuration follows best practices."""

    def test_llm_config_reads_environment_at_call_time(self, monkeypatch):
        """Model, key and endpoint come from the environment on each call."""
        _set_llm_env(monkeypatch)

        config = get_llm_config()

        assert config["api_key"] == VALID_API_KEY
        assert config["model"] == VALID_MODEL
        assert config["base_url"] == VALID_BASE_URL
        assert config["custom_llm_provider"] == "openai"

    def test_llm_config_without_credentials_is_unusable(self, monkeypatch):
        """No key means no credential and no custom endpoint is configured."""
        monkeypatch.delenv("LLM_API_KEY", raising=False)
        monkeypatch.delenv("LLM_MODEL", raising=False)
        monkeypatch.delenv("LLM_BASE_URL", raising=False)

        config = get_llm_config()

        assert config["api_key"] is None
        assert config["model"] == "qwen-plus"
        assert "base_url" not in config
        assert "custom_llm_provider" not in config


class TestCompletionPolicy:
    """The completion call carries credentials and a conservative usage policy."""

    @pytest.mark.asyncio
    async def test_completion_policy_and_credentials(self, monkeypatch):
        _set_llm_env(monkeypatch)
        article = {
            "title": "Test",
            "content": "Test content about an event",
        }
        mock_response = {
            "choices": [
                {
                    "message": {
                        "content": (
                            '{"claims": [{"claim": "Test claim", "who": [], '
                            '"when": "2024", "where": "", "confidence": "HIGH"}]}'
                        )
                    }
                }
            ]
        }

        with patch(
            "src.ai.agents.collector.acompletion", new_callable=AsyncMock
        ) as mock_completion:
            mock_completion.return_value = mock_response
            await collect_claims(article)

        mock_completion.assert_awaited_once()
        kwargs = mock_completion.call_args.kwargs
        assert kwargs["api_key"] == VALID_API_KEY
        assert kwargs["model"] == VALID_MODEL
        assert kwargs["base_url"] == VALID_BASE_URL
        assert kwargs["custom_llm_provider"] == "openai"
        # Conservative usage policy: low temperature, bounded response, JSON mode.
        assert kwargs["temperature"] <= 0.5
        assert kwargs["max_tokens"] > 0
        assert kwargs["response_format"] == {"type": "json_object"}


class TestErrorRecovery:
    """Test error recovery mechanisms."""

    @pytest.mark.asyncio
    async def test_narrator_fallback_on_error(self, monkeypatch):
        """Test that narrator has fallback behavior on LLM errors."""
        _set_llm_env(monkeypatch)
        claims = [
            {
                "claim": "Test claim",
                "who": ["Entity A"],
                "when": "2024-03-01",
                "where": "Location",
                "confidence": "HIGH",
            }
        ]

        with patch(
            "src.ai.agents.narrator.acompletion", new_callable=AsyncMock
        ) as mock_completion:
            mock_completion.side_effect = Exception("LLM error")

            result = await narrate_cluster("cluster-1", claims)

        # Should fall back to the deterministic simple narrative
        assert result["key_themes"] == []
        assert result["main_entities"] == ["Entity A"]
        assert result["stance_summary"] == (
            "Group of 1 related claims about Entity A"
        )

    @pytest.mark.asyncio
    async def test_collector_error_returns_honest_fallback_outcome(self, monkeypatch):
        """A collector LLM error yields the recorded fallback outcome."""
        _set_llm_env(monkeypatch)
        article = {"title": "Test", "content": "Test content about an event"}

        with patch(
            "src.ai.agents.collector.acompletion", new_callable=AsyncMock
        ) as mock_completion:
            mock_completion.side_effect = Exception("LLM error")

            result = await collect_claims(article, include_metadata=True)

        assert isinstance(result, dict)
        outcome = result["extraction_outcome"]
        assert outcome["status"] == "fallback"
        assert outcome["quote_proposals_trusted"] is False
        assert outcome["reason"] == "structured_parse_failed"
        assert result["fallback_used"] is True
        assert result["output"]["claims"]
