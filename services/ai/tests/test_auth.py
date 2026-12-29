import pytest
from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)
AI_ROUTES = [
    (method, path)
    for path, item in app.openapi()["paths"].items()
    if path.startswith("/api/v1/ai")
    for method in item
]


@pytest.mark.parametrize(("method", "path"), AI_ROUTES)
def test_every_ai_route_needs_the_token(method, path, monkeypatch):
    monkeypatch.setenv("AI_SERVICE_TOKEN", "s3cret")
    status = lambda headers: client.request(method, path, json={}, headers=headers).status_code
    assert status({}) == 401
    assert status({"Authorization": "Bearer wrong"}) == 401
    assert status({"Authorization": "Bearer s3cret"}) not in (401, 503)
    # Cloud แทนที่ Authorization ด้วยค่าของตัวเองได้ token ของเราใน header แยกยังต้องใช้ได้
    assert status({"Authorization": "Bearer platform", "X-AI-Service-Token": "s3cret"}) not in (401, 503)
    assert status({"X-AI-Service-Token": "wrong"}) == 401


def test_missing_configuration_closes_the_service(monkeypatch):
    monkeypatch.delenv("AI_SERVICE_TOKEN", raising=False)
    assert client.post(AI_ROUTES[0][1], json={}, headers={"Authorization": "Bearer "}).status_code == 503


def test_health_stays_open(monkeypatch):
    monkeypatch.delenv("AI_SERVICE_TOKEN", raising=False)
    assert client.get("/health").json() == {"status": "ok"}
