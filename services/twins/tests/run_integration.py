"""Run the contract and CLI tests against a disposable local PostgreSQL database."""
import os
import secrets
import socket
import subprocess
import sys
import time
import urllib.request
from contextlib import ExitStack
from pathlib import Path
from urllib.parse import urlsplit

root = Path(__file__).resolve().parents[1]


def instance(stack, env):
    sock = stack.enter_context(socket.socket())
    sock.bind(("127.0.0.1", 0))
    sock.listen()
    base = f"http://127.0.0.1:{sock.getsockname()[1]}"
    proc = subprocess.Popen([sys.executable, "-m", "uvicorn", "twins.app:app", "--no-access-log",
                             "--fd", str(sock.fileno())], cwd=root, env=env, pass_fds=(sock.fileno(),))
    def stop():
        proc.terminate()
        try:
            proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
    stack.callback(stop)
    for _ in range(100):
        if proc.poll() is not None:
            raise RuntimeError("test server exited")
        try:
            with urllib.request.urlopen(base + "/healthz", timeout=0.5) as res:
                if res.status == 200:
                    return base
        except OSError:
            time.sleep(0.1)
    raise RuntimeError("test server did not start")


if __name__ == "__main__":
    dsn = os.environ["DATABASE_URL"]
    if urlsplit(dsn).hostname not in ("127.0.0.1", "localhost"):
        sys.exit("Use a disposable loopback PostgreSQL database for integration tests.")
    env = dict(os.environ, TWINS_CREATE_KEY=secrets.token_urlsafe(32), PYTHONPATH=str(root))
    with ExitStack() as stack:
        env["TWINS_URL"] = instance(stack, env)
        env["TWINS_SECOND_URL"] = instance(stack, env)
        for name in ("test_catalog.py", "contract.py", "hosted_contract.py", "local_integration.py"):
            subprocess.run([sys.executable, str(root / "tests" / name)], cwd=root, env=env, check=True)
