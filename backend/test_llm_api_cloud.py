import unittest
from unittest.mock import MagicMock, patch

from backend import llm_api


class LlmApiCloudChatTests(unittest.TestCase):
  def test_local_model_uses_default_ollama_module(self):
    client, model = llm_api._resolve_chat_client_and_model(
      "gemma3:12b",
      api_key="sk-test",
      is_cloud=False,
    )
    self.assertIs(client, llm_api.ollama)
    self.assertEqual(model, "gemma3:12b")

  def test_cloud_model_without_api_key_falls_back_to_local_ollama(self):
    client, model = llm_api._resolve_chat_client_and_model(
      "deepseek-v3.1:671b-cloud",
      api_key=None,
      is_cloud=True,
    )
    self.assertIs(client, llm_api.ollama)
    self.assertEqual(model, "deepseek-v3.1:671b-cloud")

  def test_cloud_model_with_api_key_uses_ollama_com_and_strips_suffix(self):
    fake_client = MagicMock()
    with patch("backend.llm_api.ollama.Client", return_value=fake_client) as mock_client_cls:
      client, model = llm_api._resolve_chat_client_and_model(
        "gpt-oss:120b-cloud",
        api_key="sk-secret",
        is_cloud=True,
      )
    self.assertIs(client, fake_client)
    self.assertEqual(model, "gpt-oss:120b")
    mock_client_cls.assert_called_once_with(
      host="https://ollama.com",
      headers={"Authorization": "Bearer sk-secret"},
    )

  def test_cloud_model_colon_cloud_suffix_and_remote_model(self):
    fake_client = MagicMock()
    with patch("backend.llm_api.ollama.Client", return_value=fake_client) as mock_client_cls:
      _, model_colon = llm_api._resolve_chat_client_and_model(
        "gemma4:31b:cloud",
        api_key="sk-secret",
      )
      _, model_remote = llm_api._resolve_chat_client_and_model(
        "my-alias:latest",
        api_key="sk-secret",
        remote_host="https://ollama.com",
        remote_model="gemma4:31b",
      )
    self.assertEqual(model_colon, "gemma4:31b")
    self.assertEqual(model_remote, "gemma4:31b")
    self.assertEqual(mock_client_cls.call_count, 2)

  def test_untrusted_remote_host_does_not_receive_api_key(self):
    fake_client = MagicMock()
    with patch("backend.llm_api.ollama.Client", return_value=fake_client) as mock_client_cls:
      llm_api._resolve_chat_client_and_model(
        "gemma4:31b:cloud",
        api_key="sk-secret",
        remote_host="https://evil.example.com",
      )
    mock_client_cls.assert_called_once_with(
      host="https://ollama.com",
      headers={"Authorization": "Bearer sk-secret"},
    )

  def test_chat_route_forwards_api_key_header_to_cloud_client(self):
    fake_client = MagicMock()
    fake_chunk = MagicMock()
    fake_chunk.message = {"role": "assistant", "content": "hi"}
    fake_chunk.model_extra = None
    fake_chunk.done = True
    fake_chunk.done_reason = "stop"
    fake_chunk.model = "gemma4:31b"
    fake_chunk.total_duration = None
    fake_chunk.prompt_eval_count = None
    fake_chunk.prompt_eval_cached_count = None
    fake_chunk.prompt_eval_duration = None
    fake_chunk.eval_count = None
    fake_chunk.eval_duration = None
    fake_client.chat.return_value = iter([fake_chunk])

    test_client = llm_api.app.test_client()
    with patch("backend.llm_api.ollama.Client", return_value=fake_client) as mock_client_cls:
      response = test_client.post(
        "/api/chat",
        headers={"X-Ollama-Api-Key": "sk-header-key"},
        json={
          "model": "gemma4:31b:cloud",
          "messages": [{"role": "user", "content": "hello"}],
          "think": False,
          "isCloud": True,
        },
      )
      body = response.get_data(as_text=True)

    self.assertEqual(response.status_code, 200)
    self.assertIn('"content": "hi"', body)
    mock_client_cls.assert_called_once_with(
      host="https://ollama.com",
      headers={"Authorization": "Bearer sk-header-key"},
    )
    fake_client.chat.assert_called_once()
    self.assertEqual(fake_client.chat.call_args.kwargs["model"], "gemma4:31b")


if __name__ == "__main__":
  unittest.main()
