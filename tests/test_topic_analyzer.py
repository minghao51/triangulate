"""Unit tests for topic analyzer module."""

from unittest.mock import AsyncMock, patch

import pytest

from src.ai.topic_analyzer import TopicAnalyzer


@pytest.fixture
def config():
    """Test configuration."""
    return {
        "ai": {
            "model": "test-model",
            "api_key": "test-key",
        }
    }


@pytest.fixture
def analyzer(config):
    """Topic analyzer instance."""
    return TopicAnalyzer(config)


class TestTopicAnalyzer:
    """Test TopicAnalyzer class."""

    def test_init(self, config):
        """Test TopicAnalyzer initialization."""
        analyzer = TopicAnalyzer(config)

        assert analyzer.config == config
        assert analyzer.ai_config == config["ai"]

    @pytest.mark.asyncio
    async def test_detect_conflict_returns_string(self, analyzer):
        """Conflict detection normalises the model reply and defaults honestly."""
        with patch(
            "src.ai.topic_analyzer.call_llm", new_callable=AsyncMock
        ) as mock_llm:
            mock_llm.return_value = "  Ukraine_War \n"
            result = await analyzer.detect_conflict("Test topic")
            assert result == "ukraine_war"

            mock_llm.return_value = "not-a-conflict"
            assert await analyzer.detect_conflict("Test topic") == "gaza_war"

            mock_llm.side_effect = Exception("LLM unavailable")
            result = await analyzer.detect_conflict("Test topic")
            assert result == "gaza_war"

    @pytest.mark.asyncio
    async def test_generate_search_queries_returns_list(self, analyzer):
        """Query generation returns the model queries or the topic fallback."""
        with patch(
            "src.ai.topic_analyzer.call_structured_llm", new_callable=AsyncMock
        ) as mock_structured:
            mock_structured.return_value = {
                "output": {"queries": ["Gaza ceasefire", "Hamas truce"]}
            }
            result = await analyzer.generate_search_queries(
                "Test topic", "gaza_war"
            )
            assert result == ["Gaza ceasefire", "Hamas truce"]

            mock_structured.side_effect = Exception("LLM unavailable")
            fallback = await analyzer.generate_search_queries(
                "Test topic", "gaza_war"
            )
            assert fallback == ["Test topic"]

    @pytest.mark.asyncio
    async def test_prioritize_sources_empty(self, analyzer):
        """Test source prioritization with empty list."""
        result = await analyzer.prioritize_sources(
            "Test topic",
            "gaza_war",
            []
        )

        assert result == []

    @pytest.mark.asyncio
    async def test_prioritize_sources_returns_list(self, analyzer):
        """Source prioritization scores, defaults and sorts deterministically."""
        sources = [
            {"name": "Source A", "url": "http://a.com"},
            {"name": "Source B", "url": "http://b.com"},
            {"name": "Source C", "url": "http://c.com"},
        ]

        with patch(
            "src.ai.topic_analyzer.call_structured_llm", new_callable=AsyncMock
        ) as mock_structured:
            mock_structured.return_value = {
                "output": {"scores": {"Source A": 0.2, "Source B": 0.9}}
            }
            result = await analyzer.prioritize_sources(
                "Test topic", "gaza_war", sources
            )

        assert [source["name"] for source in result] == [
            "Source B",
            "Source C",
            "Source A",
        ]
        assert [source["relevance_score"] for source in result] == [0.9, 0.5, 0.2]
        assert all(source["url"].startswith("http://") for source in result)
