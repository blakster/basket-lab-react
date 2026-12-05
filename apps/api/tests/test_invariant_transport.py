import pytest


JSON_POSTS = [
    ("/api/insights", {"baskets": []}),
    ("/api/optimize", {"series": {}}),
    ("/api/ingest", {}),
    ("/api/ingest/ensure", {"schemeCodes": []}),
    ("/api/portfolio/health", {"positions": []}),
    ("/api/portfolio/commission-check", {"instrumentIds": []}),
    (
        "/api/portfolio/transactions",
        {
            "scheme": {"schemeCode": "123456", "name": "Fund"},
            "date": "2024-01-01",
            "kind": "buy",
            "units": 1,
            "amount": 100,
        },
    ),
]


@pytest.mark.parametrize("path,payload", JSON_POSTS)
def test_json_post_endpoints_reject_text_plain(client, path, payload):
    import json

    response = client.post(
        path,
        content=json.dumps(payload),
        headers={"Content-Type": "text/plain"},
    )

    assert response.status_code == 415


@pytest.mark.parametrize("path,_payload", JSON_POSTS)
def test_malformed_json_is_never_a_valid_request(client, path, _payload):
    response = client.post(
        path,
        content="{not-json",
        headers={"Content-Type": "application/json"},
    )

    assert response.status_code == 422


def test_malformed_ingest_json_has_no_side_effect(client, monkeypatch):
    called = []
    monkeypatch.setattr(
        "app.main.resolve_ingest_files",
        lambda **kwargs: called.append(kwargs) or ([], None),
    )

    response = client.post(
        "/api/ingest",
        content="{not-json",
        headers={"Content-Type": "application/json"},
    )

    assert response.status_code == 422
    assert called == []


def test_empty_ingest_body_remains_a_valid_default_request(client):
    response = client.post("/api/ingest", content=b"", headers={"Content-Type": "application/json"})

    assert response.status_code == 200


@pytest.mark.parametrize("path", ["/api/ingest", "/api/ingest/ensure"])
def test_bodyless_post_needs_no_content_type(client, path):
    response = client.post(path)

    assert response.status_code == 200
