import unittest
from unittest.mock import MagicMock, patch

from backend.ollama import cloud_account


def _mock_response(status_code=200, json_data=None):
  resp = MagicMock()
  resp.status_code = status_code
  resp.json.return_value = json_data
  return resp


class CloudAccountTests(unittest.TestCase):
  def setUp(self):
    cloud_account.clear_account_caches()

  def test_unconfigured_returns_false(self):
    self.assertEqual(
      cloud_account.get_cloud_balance(None),
      {"configured": False, "balance": None, "cacheHit": False},
    )
    self.assertEqual(
      cloud_account.get_cloud_usage(""),
      {"configured": False, "usage": None, "cacheHit": False},
    )

  def test_balance_caches_response(self):
    payload = {
      "included": {
        "balance_usd": 42.5,
        "allowance_usd": 60.0,
        "period": {"from": "2026-12-01T00:00:00Z", "until": "2027-01-01T00:00:00Z"},
      },
      "purchased": {"balance_usd": 10.0},
    }
    mock_client = MagicMock()
    mock_client.__enter__.return_value.get.return_value = _mock_response(200, payload)

    with patch("backend.ollama.cloud_account.httpx.Client", return_value=mock_client):
      first = cloud_account.get_cloud_balance("sk-test-123")
      second = cloud_account.get_cloud_balance("sk-test-123")

    self.assertTrue(first["configured"])
    self.assertFalse(first["cacheHit"])
    self.assertEqual(first["balance"]["included"]["balance_usd"], 42.5)
    self.assertTrue(second["cacheHit"])
    self.assertEqual(mock_client.__enter__.return_value.get.call_count, 1)

  def test_usage_normalizes_range_and_handles_401(self):
    mock_client = MagicMock()
    mock_client.__enter__.return_value.get.return_value = _mock_response(401, {"error": "unauthorized"})

    with patch("backend.ollama.cloud_account.httpx.Client", return_value=mock_client):
      with self.assertRaises(cloud_account.CloudAccountError) as ctx:
        cloud_account.get_cloud_usage("bad-key", range_value="invalid")
    self.assertEqual(ctx.exception.status_code, 401)

  def test_rate_limit_error(self):
    mock_client = MagicMock()
    mock_client.__enter__.return_value.get.return_value = _mock_response(429, {"error": "rate limited"})

    with patch("backend.ollama.cloud_account.httpx.Client", return_value=mock_client):
      with self.assertRaises(cloud_account.CloudAccountError) as ctx:
        cloud_account.get_cloud_balance("sk-test-429", force_refresh=True)
    self.assertEqual(ctx.exception.status_code, 429)


if __name__ == "__main__":
  unittest.main()
