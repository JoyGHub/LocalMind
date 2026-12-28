import unittest
from unittest.mock import MagicMock, patch

from backend import llm_api
from backend.ollama import routes as ollama_routes


class LlmApiCloudChatTests(unittest.TestCase):
  def test_local_model_uses_default_ollama_module(self):
    client, model = ollama_routes._resolve_chat_client_and_model(
      "gemma3:12b",
      api_key="sk-test",
      is_cloud=False,
    )
    self.assertIs(client, ollama_routes.ollama)
    self.assertEqual(model, "gemma3:12b")

  def test_cloud_model_without_api_key_falls_back_to_local_ollama(self):
    client, model = ollama_routes._resolve_chat_client_and_model(
      "deepseek-v3.1:671b-cloud",
      api_key=None,
      is_cloud=True,
    )
    self.assertIs(client, ollama_routes.ollama)
    self.assertEqual(model, "deepseek-v3.1:671b-cloud")

  def test_cloud_model_with_api_key_uses_ollama_com_and_strips_suffix(self):
    fake_client = MagicMock()
    with patch("backend.ollama.routes.ollama.Client", return_value=fake_client) as mock_client_cls:
      client, model = ollama_routes._resolve_chat_client_and_model(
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
    with patch("backend.ollama.routes.ollama.Client", return_value=fake_client) as mock_client_cls:
      _, model_colon = ollama_routes._resolve_chat_client_and_model(
        "gemma4:31b:cloud",
        api_key="sk-secret",
      )
      _, model_remote = ollama_routes._resolve_chat_client_and_model(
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
    with patch("backend.ollama.routes.ollama.Client", return_value=fake_client) as mock_client_cls:
      ollama_routes._resolve_chat_client_and_model(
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
    with patch("backend.ollama.routes.ollama.Client", return_value=fake_client) as mock_client_cls:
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

  def test_chat_route_omits_non_positive_num_predict_for_cloud_models(self):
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
    with patch("backend.ollama.routes.ollama.Client", return_value=fake_client):
      response = test_client.post(
        "/api/chat",
        headers={"X-Ollama-Api-Key": "sk-header-key"},
        json={
          "model": "gemma4:31b:cloud",
          "messages": [{"role": "user", "content": "hello"}],
          "think": False,
          "isCloud": True,
          "options": {"temperature": 0.7, "num_predict": -1},
        },
      )
      _ = response.get_data(as_text=True)

    self.assertEqual(response.status_code, 200)
    sent_options = fake_client.chat.call_args.kwargs["options"]
    self.assertEqual(sent_options, {"temperature": 0.7})

  def test_chat_route_keeps_negative_num_predict_for_local_models(self):
    fake_chunk = MagicMock()
    fake_chunk.message = {"role": "assistant", "content": "hi"}
    fake_chunk.model_extra = None
    fake_chunk.done = True
    fake_chunk.done_reason = "stop"
    fake_chunk.model = "gemma3:12b"
    fake_chunk.total_duration = None
    fake_chunk.prompt_eval_count = None
    fake_chunk.prompt_eval_cached_count = None
    fake_chunk.prompt_eval_duration = None
    fake_chunk.eval_count = None
    fake_chunk.eval_duration = None

    test_client = llm_api.app.test_client()
    with patch("backend.ollama.routes.ollama.chat", return_value=iter([fake_chunk])) as mock_chat:
      response = test_client.post(
        "/api/chat",
        json={
          "model": "gemma3:12b",
          "messages": [{"role": "user", "content": "hello"}],
          "think": False,
          "isCloud": False,
          "options": {"temperature": 0.7, "num_predict": -1},
        },
      )
      _ = response.get_data(as_text=True)

    self.assertEqual(response.status_code, 200)
    sent_options = mock_chat.call_args.kwargs["options"]
    self.assertEqual(sent_options, {"temperature": 0.7, "num_predict": -1})

  def test_chat_route_keeps_positive_num_predict_for_cloud_models(self):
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
    with patch("backend.ollama.routes.ollama.Client", return_value=fake_client):
      response = test_client.post(
        "/api/chat",
        headers={"X-Ollama-Api-Key": "sk-header-key"},
        json={
          "model": "gemma4:31b:cloud",
          "messages": [{"role": "user", "content": "hello"}],
          "think": False,
          "isCloud": True,
          "options": {"temperature": 0.7, "num_predict": 2048},
        },
      )
      _ = response.get_data(as_text=True)

    self.assertEqual(response.status_code, 200)
    sent_options = fake_client.chat.call_args.kwargs["options"]
    self.assertEqual(sent_options, {"temperature": 0.7, "num_predict": 2048})


if __name__ == "__main__":
  unittest.main()
