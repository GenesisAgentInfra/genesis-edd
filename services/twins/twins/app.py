"""HTTP boundary. Store owns run isolation and Catalog owns provider semantics."""
import asyncio
import base64
import hmac
import json
import logging
import os
from contextlib import asynccontextmanager
from urllib.parse import unquote, unquote_plus

from psycopg import OperationalError
from psycopg_pool import PoolTimeout
from starlette.applications import Starlette
from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from . import workspace
from .catalog import Catalog, MAX_STATE_BYTES
from .errors import Problem
from .store import Store

MAX_BODY = 64 * 1024
LOG = logging.getLogger(__name__)


def bearer(req):
    scheme, _, token = req.headers.get("authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token or len(token) > 256:
        raise Problem(401, "bearer token required")
    return token


async def body(req):
    data = bytearray()
    async for chunk in req.stream():
        if len(data) + len(chunk) > MAX_BODY:
            raise Problem(413, "request body too large")
        data.extend(chunk)
    return bytes(data)


def parse(raw):
    def invalid(value):
        raise ValueError("not a finite JSON number")
    try:
        value = json.loads(raw, parse_constant=invalid)
        # PostgreSQL JSONB rejects NUL and unpaired surrogates.
        encoded = json.dumps(value, ensure_ascii=False, allow_nan=False).encode()
        if b"\\u0000" in encoded:
            raise ValueError("invalid string")
        return value
    except (ValueError, UnicodeError, RecursionError) as exc:
        raise Problem(400, "invalid JSON") from exc


async def create(req):
    if not hmac.compare_digest(bearer(req).encode(), req.app.state.create_key):
        raise Problem(403, "invalid provisioning credential")
    data = parse(await body(req))
    if not isinstance(data, dict) or data.keys() - {"services", "ttl_seconds", "seed"}:
        raise Problem(422, "expected services, optional ttl_seconds and seed")
    names, seed, ttl = data.get("services"), data.get("seed", {}), data.get("ttl_seconds", 3600)
    catalog = req.app.state.catalog
    if (not isinstance(names, list) or not names or any(not isinstance(n, str) or n not in catalog.definitions for n in names)
            or len(names) != len(set(names))):
        raise Problem(422, "provide a nonempty list of unique catalog service names")
    if not isinstance(seed, dict) or seed.keys() - set(names) or type(ttl) is not int or not 60 <= ttl <= 86400:
        raise Problem(422, "invalid seed or TTL (60 to 86400 seconds)")
    baselines = workspace.baselines(catalog, names, seed, MAX_STATE_BYTES)
    run = await run_in_threadpool(req.app.state.store.create, baselines, ttl)
    metadata = catalog.describe()
    run["services"] = {n: {"base_path": f"/v1/runs/{run['id']}/services/{n}", **metadata[n]} for n in names}
    return JSONResponse(run, status_code=201, headers={"Cache-Control": "no-store"})


async def manage(req):
    run_id, token = req.path_params["run_id"], bearer(req)
    store = req.app.state.store
    view = req.path_params.get("view")
    if view is None and req.method == "DELETE":
        await run_in_threadpool(store.remove, run_id, token)
        return Response(status_code=204)
    if view == "reset" and req.method == "POST":
        return JSONResponse(await run_in_threadpool(store.reset, run_id, token))
    if view not in (None, "events", "state") or req.method not in ("GET", "HEAD"):
        raise Problem(404, "unknown operation")
    try:
        after, limit = int(req.query_params.get("after", 0)), int(req.query_params.get("limit", 20))
        if not 0 <= after <= 2147483647 or not 1 <= limit <= 50:
            raise ValueError
    except ValueError as exc:
        raise Problem(400, "invalid pagination") from exc
    return JSONResponse(await run_in_threadpool(store.inspect, run_id, token, view, after, limit),
                        headers={"Cache-Control": "no-store"})


async def provider(req):
    token, params = bearer(req), req.path_params
    path = "/" + params["path"]
    if path.startswith(("//", "/__standin/")):
        raise Problem(404, "unknown provider route")
    query = req.scope["query_string"]
    if len(query) > 4096:
        raise Problem(414, "query too large")
    # Keep encoded provider IDs intact; ASGI path parameters are already decoded.
    prefix = f"/v1/runs/{params['run_id']}/services/{params['name']}/".encode()
    raw_path = req.scope["raw_path"]
    if not raw_path.startswith(prefix):
        raise Problem(400, "invalid path")
    try:
        target = "/" + raw_path[len(prefix):].decode("ascii")
        if query:
            target += "?" + query.decode("ascii")
        if chr(0) in unquote(target, errors="strict"):
            raise ValueError()
        raw = await body(req)
        mime = req.headers.get("content-type", "").split(";")[0].lower()
        binary = any(method==req.method and pattern.match(target.split("?",1)[0])
                     for method,pattern in req.app.state.catalog.uploads.get(params["name"],()))
        if not binary and raw and mime == "application/json":
            parse(raw)
        elif not binary:
            decoded = raw.decode("utf8")
            if mime == "application/x-www-form-urlencoded":
                decoded = unquote_plus(decoded, errors="strict")
            if chr(0) in decoded:
                raise ValueError()
    except (UnicodeError, ValueError) as exc:
        raise Problem(400, "invalid request encoding") from exc
    name = params["name"]
    retry_key = req.headers.get("idempotency-key") if name in ("loops","resend") else None
    session = req.headers.get("workbook-session-id") if name == "excel" else None
    dropbox_arg = req.headers.get("dropbox-api-arg") if name == "dropbox" else None
    def invoke(states):
        return workspace.linked_call(req.app.state.catalog, states, name,
                                     (req.method, target, mime, raw, retry_key, session, dropbox_arg), MAX_STATE_BYTES)
    code, answer, extra = await run_in_threadpool(req.app.state.store.call, params["run_id"], token,
                                                 name, invoke, workspace.scope(name))
    safe = {k.lower(): v for k, v in extra.items() if k.lower() in {"retry-after", "x-restli-id", "etag", "link", "dropbox-api-result"}
            and v.isascii() and v.isprintable() and len(v) < 4096}
    if code in (204, 304) or (code == 202 and answer is None):
        return Response(status_code=code, headers=safe)
    if (isinstance(answer, dict) and "content_base64" in answer and
            extra.get("content-type") == "application/octet-stream"):
        return Response(base64.b64decode(answer["content_base64"], validate=True), status_code=code,
                        headers=safe, media_type="application/octet-stream")
    if isinstance(answer, str) and any(k.lower() == "content-type" and v == "text/plain" for k, v in extra.items()):
        return Response(answer, status_code=code, headers=safe, media_type="text/plain")
    return JSONResponse(answer, status_code=code, headers=safe)


async def health(req):
    def ping():
        with req.app.state.store.pool.connection() as db:
            db.execute("SELECT 1")
    await run_in_threadpool(ping)
    return JSONResponse({"status": "ok"})


async def catalog(req):
    return JSONResponse({"services": req.app.state.catalog.describe()})


async def cleanup(store):
    while True:
        try:
            await run_in_threadpool(store.purge)
        except (OperationalError, PoolTimeout):
            LOG.warning("Expiry cleanup could not reach PostgreSQL")
        await asyncio.sleep(60)


@asynccontextmanager
async def lifespan(app):
    key = os.environ["TWINS_CREATE_KEY"].strip()
    if len(key) < 32:
        raise RuntimeError("TWINS_CREATE_KEY needs at least 32 characters")
    app.state.create_key, app.state.catalog = key.encode(), Catalog()
    store = app.state.store = Store(os.environ["DATABASE_URL"])
    await run_in_threadpool(store.open)
    worker = asyncio.create_task(cleanup(store))
    try:
        yield
    finally:
        worker.cancel()
        await asyncio.gather(worker, return_exceptions=True)
        await run_in_threadpool(store.pool.close)


async def problem(req, exc):
    return JSONResponse({"error": str(exc)}, status_code=exc.status)


async def unavailable(req, exc):
    return JSONResponse({"error": "database unavailable"}, status_code=503)


RUN = "/v1/runs/{run_id:uuid}"
app = Starlette(routes=[
    Route("/healthz", health), Route("/v1/catalog", catalog), Route("/v1/runs", create, methods=["POST"]),
    Route(RUN, manage, methods=["GET", "DELETE"]),
    Route(RUN + "/{view}", manage, methods=["GET", "POST"]),
    Route(RUN + "/services/{name}/{path:path}", provider, methods=["GET", "POST", "PATCH", "PUT", "DELETE"]),
], lifespan=lifespan, exception_handlers={Problem: problem, OperationalError: unavailable, PoolTimeout: unavailable})
