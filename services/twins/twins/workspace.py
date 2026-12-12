"""Resolve shared identities and files only among services selected in this run."""
import copy
import json

from .errors import Problem

DRIVE = "google-drive"
EDITORS = {
    "google-docs": ("documents", "documentId", "document", "/v1/documents"),
    "google-sheets": ("spreadsheets", "spreadsheetId", "spreadsheet", "/v4/spreadsheets"),
    "google-slides": ("presentations", "presentationId", "presentation", "/v1/presentations"),
}


def scope(name):
    if name in ("onedrive","excel"):
        return ("onedrive","excel")
    if name=="google-calendar":
        return (name,"google-meet")
    if name == DRIVE:
        return (DRIVE, *EDITORS)
    return (name, DRIVE) if name in EDITORS else (name,)


def label(row, name):
    return row["properties"] if name == "google-sheets" else row


def mime(name):
    return "application/vnd.google-apps." + EDITORS[name][2]


def check_size(states, limit):
    if any(len(json.dumps(item).encode()) > limit for item in states.values()):
        raise Problem(413, "linked service state limit reached")


def empty_resource(catalog, name, item):
    collection, key, _, path = EDITORS[name]
    title = {"title": item["name"]}
    body = {"properties": title} if name == "google-sheets" else title
    # Only synthesize the empty resource. Never call the HTTP transport or
    # record an extra agent action for state derived from a Drive request.
    state, _, (code, _, _) = catalog.call(name, catalog.baseline(name, {}), "POST", path,
                                         "application/json", json.dumps(body).encode())
    if code != 200:
        raise Problem(422, "invalid linked file")
    row = state["collections"][collection][0]
    row[key] = item["id"]
    return row


def baselines(catalog, names, seed, limit):
    # Resolve the delegated principal before assigning ownership to any files.
    identities = {}
    states = {}
    if "microsoft" in names:
        graph = states["microsoft"] = catalog.baseline("microsoft", seed.get("microsoft", {}))
        identities["onedrive"] = identities["excel"] = graph["collections"]["identity"][0]["id"]
    elif "onedrive" in names and "excel" in names:
        for sibling in ("onedrive","excel"):
            config = seed.get(sibling,{})
            if isinstance(config,dict) and config.get("identity"):
                states[sibling] = catalog.baseline(sibling,config)
                actor = states[sibling]["collections"]["identity"][0]["id"]
                identities["onedrive"] = identities["excel"] = actor
                break
    for name in names:
        if name in states:
            continue
        config = seed.get(name, {})
        if name in identities and isinstance(config, dict) and not config.get("identity", []):
            if "identity" in config and config["identity"] != []:
                raise Problem(422, "invalid delegated identity")
            config = {**config, "identity":[{"id":identities[name]}]}
        states[name] = catalog.baseline(name, config)
        if name in identities and states[name]["collections"]["identity"][0]["id"] != identities[name]:
            raise Problem(422, "conflicting delegated identities")
    prepare(catalog, states, limit)
    return states


def prepare(catalog, states, limit):
    if "excel" in states and "onedrive" in states:
        from .office import initialize
        initialize(catalog,states)
        check_size(states,limit)
    if "google-meet" in states:
        try:
            events = states.get("google-calendar",{}).get("collections",{}).get("events",[])
            users = states.get("google-workspace",{}).get("collections",{}).get("users",[])
            catalog.engine.PROTOCOLS["google-meet"].link(states["google-meet"]["collections"],events,users)
            check_size({"google-meet":states["google-meet"]},limit)
        except (TypeError,KeyError,ValueError,AttributeError,IndexError,OverflowError) as exc:
            raise Problem(422,"invalid Calendar or Meet linkage") from exc
    if DRIVE not in states:
        return
    files = states[DRIVE]["collections"]["files"]
    by_id = {item["id"]: item for item in files}
    make = catalog.engine.PROTOCOLS[DRIVE].metadata
    if sum(f["mimeType"] in {mime(k) for k in EDITORS} for f in files) > 500:
        raise Problem(413, "too many linked files")
    try:
        for name in sorted(EDITORS.keys() & states.keys()):
            collection, key, _, _ = EDITORS[name]
            rows = states[name]["collections"][collection]
            ids = set()
            for row in rows:
                identity, title = row[key], label(row, name).get("title", "")
                if identity in ids:
                    raise ValueError()
                ids.add(identity)
                if identity in by_id:
                    current = by_id[identity]
                    if (current["mimeType"], current["name"]) != (mime(name), title):
                        raise ValueError()
                else:
                    by_id[identity] = make(identity, title, mime(name))
                    files.append(by_id[identity])
            for f in files:
                if f["mimeType"] == mime(name) and f["id"] not in ids:
                    rows.append(empty_resource(catalog, name, f))
    except (TypeError, ValueError, KeyError, AttributeError) as exc:
        raise Problem(422, "conflicting Drive and editor seed") from exc
    check_size(states, limit)


def linked_call(catalog, states, name, args, limit):
    updated, event, result = catalog.call(name, states[name], *args)
    changes = {name: updated}
    if name in ("excel","onedrive") and "excel" in states and "onedrive" in states:
        from .office import synchronize
        if result[0]<300 and updated["collections"]!=states[name]["collections"]:
            synchronize(catalog,states,name,changes)
            check_size(changes,limit)
        return changes,event,result
    if name=="google-calendar" and "google-meet" in states and 200<=result[0]<300:
        if updated["collections"]["events"]!=states[name]["collections"]["events"]:
            meet=copy.deepcopy(states["google-meet"])
            spaces=meet["collections"]["spaces"]
            present={r["meetingCode"] for r in spaces}
            for row in updated["collections"]["events"]:
                code=(row.get("conferenceData") or {}).get("conferenceId")
                if code and code not in present:
                    spaces.append(catalog.engine.PROTOCOLS["google-meet"].space(code))
                    present.add(code)
            changes["google-meet"]=meet
            check_size(changes,limit)
        return changes,event,result
    if (DRIVE not in states or len(states) == 1 or result[0] >= 300
            or updated["collections"] == states[name]["collections"]):
        return changes, event, result
    if name == DRIVE:
        before = {f["id"]: f for f in states[DRIVE]["collections"]["files"]}
        current = {f["id"]: f for f in updated["collections"]["files"]}
        for editor in sorted(EDITORS.keys() & states.keys()):
            collection, key, _, _ = EDITORS[editor]
            items = [i for i, f in current.items() if f["mimeType"] == mime(editor) and i not in before]
            old = states[editor]["collections"][collection]
            if not items and all(r[key] in current and current[r[key]]["name"] == label(r, editor).get("title", "")
                                 for r in old):
                continue
            changes[editor] = copy.deepcopy(states[editor])
            rows = changes[editor]["collections"][collection]
            rows[:] = [r for r in rows if r[key] in current]
            for r in rows:
                label(r, editor)["title"] = current[r[key]]["name"]
            rows.extend(empty_resource(catalog, editor, current[i]) for i in items)
    else:
        collection, key, _, _ = EDITORS[name]
        old = {r[key]: r for r in states[name]["collections"][collection]}
        changes[DRIVE] = copy.deepcopy(states[DRIVE])
        files = changes[DRIVE]["collections"]["files"]
        by_id = {f["id"]: f for f in files}
        handler = catalog.engine.PROTOCOLS[DRIVE]
        for row in updated["collections"][collection]:
            identity = row[key]
            if row == old.get(identity):
                continue
            title = label(row, name).get("title", "")
            if identity in old:
                item = by_id[identity]
                item.update(name=title, version=str(int(item["version"]) + 1), modifiedTime=handler.now())
            elif identity in by_id:
                # Client-chosen IDs must not hijack a previously created file.
                error = {"error": {"code": 409, "message": "File ID already exists"}}
                event.update(status=409, response=error)
                return {}, event, (409, error, {})
            else:
                try:
                    files.append(handler.metadata(identity, title, mime(name)))
                except (ValueError, TypeError) as exc:
                    raise Problem(422, "invalid linked ID") from exc
    check_size(changes, limit)
    return changes, event, result
