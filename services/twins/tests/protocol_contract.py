"""Exercise the exact same flows in a standalone Docker kit and through Railway's HTTP contract."""
from urllib.parse import quote


def exercise(call):
    cal = "google-calendar"
    base = "/calendar/v3"
    root = base + "/calendars/primary"
    events = root + "/events"
    def event(name, start, end):
        return {"summary":name, "start":{"dateTime":"2027-02-02T"+start}, "end":{"dateTime":"2027-02-02T"+end}}
    one = event("Review", "10:00:00Z", "11:00:00Z")
    two = event("Planning", "02:30:00-08:00", "04:00:00-08:00")
    def api(method, path, code=200, body=None):
        return call(cal,method,path,code,body)
    first = api("POST",events,200,one)
    second = api("POST",events,200,two)
    api("POST",events,409,dict(one,id=first["id"]))
    api("POST",events,400,event("Invalid", "11:00:00Z","10:00:00Z"))
    page = api("GET",events+"?maxResults=1&orderBy=startTime&singleEvents=true")
    assert [e["id"] for e in page["items"]] == [first["id"]]
    assert api("GET",events+"?maxResults=1&orderBy=startTime&singleEvents=true&pageToken="+page["nextPageToken"])["items"][0]["id"] == second["id"]
    api("GET",events+"?pageToken=wrong",400)
    assert not api("GET",events+"?timeMin=2027-02-02T12:00:00Z")["items"]
    query = {"items":[{"id":"primary"},{"id":"missing"}],"timeMin":"2027-02-02T10:15:00Z","timeMax":"2027-02-02T14:00:00Z"}
    def busy():
        data = api("POST",base+"/freeBusy",200,query)["calendars"]
        assert data["missing"]["errors"][0]["reason"] == "notFound"
        return data["primary"]["busy"]
    assert busy() == [{"start":query["timeMin"],"end":"2027-02-02T12:00:00Z"}]
    target = events+"/"+second["id"]
    api("PATCH",target,200,{"transparency":"transparent"})
    assert busy()[0]["end"] == "2027-02-02T11:00:00Z"
    api("PATCH",events+"/"+first["id"],200,{"status":"cancelled"})
    assert busy() == []
    secondary = api("POST",base+"/calendars",200,{"summary":"Team","timeZone":"America/Los_Angeles"})
    other = base+"/calendars/"+secondary["id"]
    api("GET",other+"/events/"+second["id"],404)
    api("POST",target+"/move?destination="+secondary["id"])
    api("GET",target,404)
    assert api("GET",other+"/events/"+second["id"])["summary"] == "Planning"
    api("POST",other+"/events",200,{"start":{"date":"2027-03-14"},"end":{"date":"2027-03-15"}})
    day={"items":[{"id":secondary["id"]}],"timeMin":"2027-03-14T00:00:00Z","timeMax":"2027-03-16T00:00:00Z"}
    assert api("POST",base+"/freeBusy",200,day)["calendars"][secondary["id"]]["busy"] == [
        {"start":"2027-03-14T08:00:00Z","end":"2027-03-15T07:00:00Z"}]
    api("DELETE",other,204)
    api("GET",other,404)
    def discord(method, path, code=200, body=None):
        return call("discord",method,"/api/v10"+path,code,body)
    guild = discord("GET","/users/@me/guilds")[0]["id"]
    channels = "/guilds/"+guild+"/channels"
    channel = discord("GET",channels)[0]["id"]
    another = discord("POST",channels,201,{"name":"other"})["id"]
    messages = "/channels/"+channel+"/messages"
    discord("POST",messages,400,{"content":" "})
    message = discord("POST",messages,200,{"content":"First","channel_id":another,"id":"0"})
    assert message["channel_id"] == channel and message["id"] != "0"
    resource = messages+"/"+message["id"]
    elsewhere = "/channels/"+another+"/messages/"+message["id"]
    discord("GET",elsewhere,404)
    discord("PATCH",elsewhere,404,{"content":"Denied"})
    discord("DELETE",elsewhere,404)
    reaction = resource+"/reactions/"+quote("👍")+"/@me"
    discord("PUT",reaction,204)
    discord("PUT",reaction,204)
    assert discord("GET",resource)["reactions"][0]["count"] == 1
    discord("DELETE",reaction,204)
    assert not discord("GET",resource)["reactions"]
    assert discord("PATCH",resource,200,{"content":"Edited"})["edited_timestamp"]
    reply = discord("POST",messages,200,{"content":"Reply","message_reference":{"message_id":message["id"]}})
    assert discord("GET",messages+"?before="+reply["id"]+"&limit=1")[0]["content"] == "Edited"
    thread = discord("POST",resource+"/threads",201,{"name":"Review"})
    assert thread["parent_id"] == channel
    discord("POST",resource+"/threads",400,{"name":"Duplicate"})
    discord("POST","/channels/"+thread["id"]+"/messages",200,{"content":"Thread only"})
    assert len(discord("GET",messages)) == 2
    discord("DELETE",resource,204)
    discord("GET",resource,404)
    discord("DELETE","/channels/"+channel)
    discord("GET","/channels/"+thread["id"],404)
