"""Local-only HTTP and CLI helpers extracted from the verified #65 test driver.
Do not use hosted URLs, DSNs or credentials.
"""
import http.client,json,re,subprocess
API = "http://127.0.0.1:54321"

def require(condition, label):
    if not condition:
        raise RuntimeError(label)



def cli_failure_category(result):
    # CLI output may include local signing keys, connection strings or
    # credentials. Never print it, even on a disposable runner.
    output = (result.stdout + "\n" + result.stderr).lower()
    categories = (
        ("registry rate limit", ("toomanyrequests", "pull rate limit", "429 too many requests")),
        ("image download/network", ("failed to pull", "error pulling", "i/o timeout",
                                    "tls handshake timeout", "connection reset by peer",
                                    "temporary failure in name resolution")),
        ("port conflict", ("port is already allocated", "address already in use")),
        ("docker unavailable", ("cannot connect to the docker daemon", "docker daemon is not running")),
        ("container health", ("unhealthy", "health check failed", "healthcheck failed")),
        ("disk capacity", ("no space left on device",)),
        ("configuration", ("failed to parse config", "invalid config", "unknown flag")),
    )
    for category, markers in categories:
        if any(marker in output for marker in markers):
            return category
    return "unclassified"


def checked_cli_result(result, label):
    if result.returncode:
        raise RuntimeError(f"{label} (exit {result.returncode}; category: {cli_failure_category(result)})")
    return result


def verify_cli_diagnostics():
    # Keep the classifier executable even when stack startup fails. Verify
    # that an arbitrary secret is not interpolated into the exception.
    for raw, expected in (
        ("error: toomanyrequests: pull rate limit", "registry rate limit"),
        ("failed to pull image", "image download/network"),
        ("port is already allocated", "port conflict"),
        ("container is unhealthy", "container health"),
        ("no space left on device", "disk capacity"),
        ("unexpected output containing synthetic-secret", "unclassified"),
    ):
        result = subprocess.CompletedProcess([], 1, raw, "")
        require(cli_failure_category(result) == expected, "CLI diagnostic classification mismatch")
        try:
            checked_cli_result(result, "Test failure")
        except RuntimeError as err:
            require(str(err) == f"Test failure (exit 1; category: {expected})",
                    "CLI diagnostic disclosed raw output")
        else:
            raise RuntimeError("CLI failure incorrectly accepted")


def local_config(raw):
    candidates = []
    for m in re.finditer(r"(?m)^[ \t]*\{", raw):
        try:
            config, _ = json.JSONDecoder().raw_decode(raw[m.start():].lstrip())
        except ValueError:
            continue
        if isinstance(config, dict) and "API_URL" in config:
            candidates.append(config)
    require(len(candidates) == 1, "One local Supabase config required")
    cfg = candidates[0]
    require(cfg["API_URL"] in (API, "http://localhost:54321"), "Unexpected local API origin")
    require(cfg["DB_URL"].split("@")[-1] in ("127.0.0.1:54322/postgres", "localhost:54322/postgres"),
            "Unexpected local database")
    require(cfg["ANON_KEY"] and cfg["SERVICE_ROLE_KEY"] and cfg["ANON_KEY"] != cfg["SERVICE_ROLE_KEY"],
            "Expected separate local roles")
    return cfg


def call(path, key, token, body=None, method=None, prefer=None):
    # HTTPConnection never follows redirects and ignores proxy variables.
    require(path.startswith(("/auth/v1/", "/rest/v1/")), "Unsupported service")
    headers = {"apikey": key, "Authorization": "Bearer " + token, "Accept": "application/json"}
    if prefer:
        headers["Prefer"] = prefer
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    conn = http.client.HTTPConnection("127.0.0.1", 54321, timeout=12)
    try:
        conn.request(method or ("POST" if body is not None else "GET"), path, data, headers)
        res = conn.getresponse()
        raw = res.read()
        require(not 300 <= res.status < 400, "Local API redirected")
        try:
            return res.status, json.loads(raw) if raw else None
        except ValueError:
            raise RuntimeError(f"Unexpected local API response, HTTP {res.status}") from None
    finally:
        conn.close()


