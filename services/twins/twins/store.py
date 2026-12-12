"""Every provider call commits the new state and its receipt together."""
import hashlib
import secrets
from pathlib import Path
from uuid import uuid4

from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from psycopg_pool import ConnectionPool

from .errors import Problem

MAX_EVENTS = 1000


def digest(token):
    return hashlib.sha256(token.encode()).digest()


class Store:
    def __init__(self, dsn):
        self.pool = ConnectionPool(dsn, min_size=1, max_size=6, open=False, timeout=5,
                                   kwargs={"row_factory": dict_row, "connect_timeout": 5})

    def open(self):
        self.pool.open(wait=True, timeout=30)
        with self.pool.connection() as db:
            db.execute("SELECT pg_advisory_xact_lock(713827461)")
            db.execute("CREATE TABLE IF NOT EXISTS twin_migration (version integer PRIMARY KEY)")
            if not db.execute("SELECT 1 FROM twin_migration WHERE version=1").fetchone():
                db.execute(Path(__file__).with_name("schema.sql").read_text())
                db.execute("INSERT INTO twin_migration VALUES (1)")

    def purge(self):
        with self.pool.connection() as db:
            db.execute("""DELETE FROM twin_run WHERE id IN (SELECT id FROM twin_run
                WHERE expires_at <= now() ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED)""")

    def create(self, baselines, ttl):
        run_id, owner, agent = uuid4(), secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        with self.pool.connection() as db:
            row = db.execute("""INSERT INTO twin_run (id, owner_hash, agent_hash, expires_at)
                VALUES (%s, %s, %s, now() + %s * interval '1 second') RETURNING expires_at""",
                (run_id, digest(owner), digest(agent), ttl)).fetchone()
            for name, state in baselines.items():
                db.execute("INSERT INTO twin_service VALUES (%s, %s, %s, %s)",
                           (run_id, name, Jsonb(state), Jsonb(state)))
        return {"id": str(run_id), "expires_at": row["expires_at"].isoformat(), "generation": 1,
                "owner_token": owner, "agent_token": agent}

    @staticmethod
    def _run(db, run_id, token, *, owner, write):
        # All writers on one run take the same lock. Unrelated runs do not contend.
        credential = "owner_hash" if owner else "agent_hash"
        lock = "FOR UPDATE" if write else "FOR SHARE"
        row = db.execute(f"""SELECT id, generation, expires_at, last_seq FROM twin_run
            WHERE id = %s AND {credential} = %s AND expires_at > clock_timestamp() {lock}""",
            (run_id, digest(token))).fetchone()
        if not row:
            raise Problem(404, "run not found")
        return row

    def inspect(self, run_id, token, view, after=0, limit=20):
        with self.pool.connection() as db:
            row = self._run(db, run_id, token, owner=True, write=False)
            if view == "events":
                entries = db.execute("""SELECT seq, generation, service, entry FROM twin_event
                    WHERE run_id=%s AND seq>%s ORDER BY seq LIMIT %s""", (run_id, after, limit)).fetchall()
                return {"events": entries, "next_after": entries[-1]["seq"] if entries else after}
            if view == "state":
                rows = db.execute("""SELECT name, current_state->'collections' AS state FROM twin_service
                    WHERE run_id=%s ORDER BY name""", (run_id,)).fetchall()
                return {"generation": row["generation"], "services": {r["name"]: r["state"] for r in rows}}
            return {**row, "id": str(row["id"]), "expires_at": row["expires_at"].isoformat()}

    def reset(self, run_id, token):
        with self.pool.connection() as db:
            row = self._run(db, run_id, token, owner=True, write=True)
            db.execute("UPDATE twin_service SET current_state=baseline WHERE run_id=%s", (run_id,))
            db.execute("UPDATE twin_run SET generation=generation+1 WHERE id=%s", (run_id,))
            return {"generation": row["generation"] + 1}

    def remove(self, run_id, token):
        with self.pool.connection() as db:
            self._run(db, run_id, token, owner=True, write=True)
            db.execute("DELETE FROM twin_run WHERE id=%s", (run_id,))

    def call(self, run_id, token, name, invoke, scope):
        with self.pool.connection() as db:
            row = self._run(db, run_id, token, owner=False, write=True)
            if row["last_seq"] >= MAX_EVENTS:
                raise Problem(429, "run event limit reached")
            # The run lock serializes related state changes and the single
            # caller receipt. Fetch only enabled siblings in this same run.
            rows = db.execute("""SELECT name, current_state FROM twin_service
                WHERE run_id=%s AND name=ANY(%s)""", (run_id, list(scope))).fetchall()
            states = {r["name"]: r["current_state"] for r in rows}
            if name not in states:
                raise Problem(404, "service not in run")
            changes, event, result = invoke(states)
            seq = row["last_seq"] + 1
            for service, state in changes.items():
                if state != states[service]:
                    db.execute("UPDATE twin_service SET current_state=%s WHERE run_id=%s AND name=%s",
                               (Jsonb(state), run_id, service))
            db.execute("INSERT INTO twin_event (run_id,seq,generation,service,entry) VALUES (%s,%s,%s,%s,%s)",
                       (run_id, seq, row["generation"], name, Jsonb(event)))
            db.execute("UPDATE twin_run SET last_seq=%s WHERE id=%s", (seq, run_id))
            return result
