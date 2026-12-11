"""Keep a hosted workbook and its downloadable file in the same transaction."""
import copy

from .errors import Problem


def initialize(catalog, states):
    drive = states["onedrive"]["collections"]
    excel = states["excel"]["collections"]
    storage = catalog.engine.PROTOCOLS["onedrive"]
    export = catalog.engine.PROTOCOLS["excel"].export
    files = {r["id"]:r for r in drive["files"]}
    try:
        for book in excel["files"]:
            raw = export(book)
            if book["id"] in files:
                item = files[book["id"]]
                if ("file" not in item or item["name"] != book["name"] or item["owner_id"] != book["owner_id"]
                        or item["content_base64"] not in ("",raw)):
                    raise ValueError()
                storage.content(item,raw)
            else:
                item = storage.make(drive,files["root"],book["name"],False,book["id"],book["owner_id"],raw)
            book["canEdit"] = storage.access(drive,item,"write")
    except (TypeError, ValueError, KeyError, AttributeError) as exc:
        raise Problem(422,"conflicting OneDrive and Excel seed") from exc


def synchronize(catalog, states, name, changes):
    storage = catalog.engine.PROTOCOLS["onedrive"]
    if name == "excel":
        current = changes[name]["collections"]["files"]
        before = {b["id"]:b for b in states[name]["collections"]["files"]}
        changed = [b for b in current if b != before[b["id"]]]
        if not changed:
            return  # Temporary sessions have a private working copy.
        target = changes["onedrive"] = copy.deepcopy(states["onedrive"])
        files = {f["id"]:f for f in target["collections"]["files"]}
        for book in changed:
            storage.content(files[book["id"]],catalog.engine.PROTOCOLS["excel"].export(book))
        return
    drive = changes[name]["collections"]
    files = {r["id"]:r for r in drive["files"]}
    old = {r["id"]:r for r in states[name]["collections"]["files"]}
    result = changes["excel"] = copy.deepcopy(states["excel"])
    excel = result["collections"]
    retained = []
    active = set()
    for book in excel["files"]:
        item = files.get(book["id"])
        # Never let stale editor state overwrite replacement bytes.
        if (not item or not item["name"].lower().endswith(".xlsx")
                or item["content_base64"] != old[book["id"]]["content_base64"]):
            continue
        book.update(name=item["name"],canEdit=storage.access(drive,item,"write"))
        retained.append(book)
        if book["canEdit"]:
            active.add(book["id"])
    excel["files"] = retained
    excel["sessions"] = [s for s in excel["sessions"] if s["itemId"] in active]
