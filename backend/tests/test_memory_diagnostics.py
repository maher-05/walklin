from app.main import _memory_diagnostic_reason


def test_memory_diagnostics_map_auth_failures_to_sanitized_reasons():
    assert _memory_diagnostic_reason(401, "Invalid or expired access token.") == "invalid_bearer"
    assert _memory_diagnostic_reason(401, "Invalid persistent memory credentials") == "invalid_memory_identity"


def test_memory_diagnostics_never_return_untrusted_error_text():
    secret_like_detail = "private-memory-secret"
    assert _memory_diagnostic_reason(401, secret_like_detail) == "unauthorized"
    assert _memory_diagnostic_reason(422, secret_like_detail) == "request_validation_failed"


def test_backend_runtime_has_the_postgres_driver_used_by_memory_storage():
    import psycopg

    assert psycopg.__version__
