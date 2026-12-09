"""Unit tests for Web Push subscription detection (no network)."""

from modules.foundation.service.web_push_client import is_web_push_subscription


def test_is_web_push_subscription_accepts_valid_json() -> None:
    token = (
        '{"endpoint":"https://fcm.googleapis.com/fcm/send/abc",' '"keys":{"p256dh":"x","auth":"y"}}'
    )
    assert is_web_push_subscription(token) is True


def test_is_web_push_subscription_rejects_expo_and_plain() -> None:
    assert is_web_push_subscription("ExponentPushToken[xxxx]") is False
    assert is_web_push_subscription("fcm-device-token") is False
    assert is_web_push_subscription(None) is False
    assert is_web_push_subscription("{not-json") is False
    assert is_web_push_subscription('{"endpoint":"x"}') is False
