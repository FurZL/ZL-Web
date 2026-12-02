"""滑块验证码端点单元测试（使用内存 FakeRedis，不依赖外部网络或 Redis）。"""

from __future__ import annotations

import base64
import io

from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from app.api import deps
from app.api.v1.endpoints import captcha


class _FakePipeline:
    def __init__(self, store: dict[str, str]):
        self._store = store
        self._ops: list[tuple[str, tuple]] = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    def incr(self, key: str):
        self._ops.append(("incr", (key,)))
        return self

    def expire(self, key: str, seconds: int):
        self._ops.append(("expire", (key, seconds)))
        return self

    async def execute(self):
        results = []
        for op, args in self._ops:
            if op == "incr":
                k = args[0]
                val = int(self._store.get(k, "0")) + 1
                self._store[k] = str(val)
                results.append(val)
            elif op == "expire":
                results.append(True)
        self._ops.clear()
        return results


class _FakeRedis:
    def __init__(self):
        self.store: dict[str, str] = {}

    async def set(self, key: str, value: str, ex=None):
        self.store[key] = value
        return True

    async def getdel(self, key: str):
        return self.store.pop(key, None)

    def pipeline(self, transaction: bool = True):
        return _FakePipeline(self.store)


def _make_client(monkeypatch) -> tuple[TestClient, _FakeRedis]:
    fake_redis = _FakeRedis()
    monkeypatch.setattr(captcha, "redis", fake_redis)
    monkeypatch.setattr(deps, "redis", fake_redis)

    async def _no_network_bg():
        return None

    monkeypatch.setattr(captcha, "_fetch_bg_bytes", _no_network_bg)

    app = FastAPI()
    app.include_router(captcha.router)
    return TestClient(app), fake_redis


def _decode_data_uri(uri: str) -> Image.Image:
    header, b64 = uri.split(",", 1)
    assert header.startswith("data:image/")
    raw = base64.b64decode(b64)
    return Image.open(io.BytesIO(raw))


def test_challenge_omits_gap_x_and_returns_rendered_images(monkeypatch):
    client, fake_redis = _make_client(monkeypatch)
    resp = client.get("/captcha/challenge")
    assert resp.status_code == 200
    body = resp.json()
    assert body["success"] is True
    data = body["data"]

    assert "gap_x" not in data
    assert "gap_y" not in data
    assert data["token"]
    assert data["width"] == captcha.WIDTH
    assert data["height"] == captcha.HEIGHT
    assert data["piece_size"] == captcha.PIECE_SIZE
    assert 20 <= data["y"] < 110

    bg_img = _decode_data_uri(data["bg_image"])
    piece_img = _decode_data_uri(data["piece_image"])
    assert bg_img.size == (captcha.WIDTH, captcha.HEIGHT)
    assert piece_img.size == (captcha.PIECE_SIZE, captcha.PIECE_SIZE)
    assert f"captcha:{data['token']}" in fake_redis.store


def test_verify_valid_x_passes_and_replay_fails(monkeypatch):
    client, fake_redis = _make_client(monkeypatch)
    challenge = client.get("/captcha/challenge").json()["data"]
    token = challenge["token"]
    gap_x = int(fake_redis.store[f"captcha:{token}"].split(",")[0])

    ok_resp = client.post("/captcha/verify", json={"token": token, "x": gap_x + 2})
    assert ok_resp.status_code == 200
    vtoken = ok_resp.json()["data"]["verification_token"]
    assert vtoken

    # 同一 challenge token 重放必须失败
    replay_resp = client.post("/captcha/verify", json={"token": token, "x": gap_x})
    assert replay_resp.status_code == 400
    assert replay_resp.json()["detail"]["code"] == "CAPTCHA_EXPIRED"


def test_verify_wrong_x_fails_and_consumes_challenge(monkeypatch):
    client, fake_redis = _make_client(monkeypatch)
    challenge = client.get("/captcha/challenge").json()["data"]
    token = challenge["token"]
    gap_x = int(fake_redis.store[f"captcha:{token}"].split(",")[0])

    wrong_x = gap_x + captcha.TOLERANCE + 20
    fail_resp = client.post("/captcha/verify", json={"token": token, "x": wrong_x})
    assert fail_resp.status_code == 400
    assert fail_resp.json()["detail"]["code"] == "CAPTCHA_FAILED"

    # 失败后原 token 已被消耗，不能继续尝试暴力枚举
    retry_resp = client.post("/captcha/verify", json={"token": token, "x": gap_x})
    assert retry_resp.status_code == 400
    assert retry_resp.json()["detail"]["code"] == "CAPTCHA_EXPIRED"


def test_captcha_endpoints_enforce_rate_limit(monkeypatch):
    client, _ = _make_client(monkeypatch)

    for _ in range(30):
        r = client.get("/captcha/challenge")
        assert r.status_code == 200
    limited_challenge = client.get("/captcha/challenge")
    assert limited_challenge.status_code == 429

    for _ in range(30):
        r = client.post("/captcha/verify", json={"token": "missing", "x": 0})
        assert r.status_code == 400
    limited_verify = client.post("/captcha/verify", json={"token": "missing", "x": 0})
    assert limited_verify.status_code == 429
