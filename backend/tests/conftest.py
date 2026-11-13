from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

from app.api.sessions import sessions
from app.core import auth
from app.core.dashboard_links import dashboard_link_service
from app.main import app


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    """Start a fresh in-memory application with a predictable pairing code."""
    monkeypatch.setattr(auth.secrets, "randbelow", lambda _: 123456)
    sessions.clear()
    dashboard_link_service.reset()

    with TestClient(app) as test_client:
        yield test_client

    sessions.clear()
    dashboard_link_service.reset()


def pair_client(
    client: TestClient,
    client_type: str,
    device_name: str,
) -> tuple[dict[str, str], str]:
    response = client.post(
        "/api/v1/pairing/exchange",
        json={
            "pairing_code": "123456",
            "device_name": device_name,
            "client_type": client_type,
        },
    )
    assert response.status_code == 200
    payload = response.json()
    return {"Authorization": f"Bearer {payload['access_token']}"}, payload["device_id"]
