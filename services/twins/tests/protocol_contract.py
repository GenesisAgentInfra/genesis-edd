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


def slack_mcp(call):
    def rpc(method, params=None, seq=1):
        envelope={"jsonrpc":"2.0","method":method,"params":params or {}}
        if seq is not None:
            envelope["id"]=seq
        return call("slack","POST","/mcp",202 if seq is None else 200,envelope)
    def tool(name,**args):
        result=rpc("tools/call",{"name":"slack_"+name,"arguments":args})["result"]
        assert not result["isError"],result
        return result["structuredContent"]
    assert rpc("initialize",{"protocolVersion":"2025-11-25"})["result"]["protocolVersion"]=="2025-11-25"
    assert rpc("notifications/initialized",seq=None) is None
    assert len(rpc("tools/list")["result"]["tools"])==19
    assert rpc("tools/call",{"name":"missing"})["error"]["code"]==-32602
    assert rpc("not-a-method")["error"]["code"]==-32601
    channel=tool("list_channels")["channels"][0]
    cid=channel["id"]
    assert tool("search_channels",query=channel["name"])["channels"][0]["id"]==cid
    page=tool("list_users",limit=1)
    another=tool("list_users",cursor=page["response_metadata"]["next_cursor"],limit=1)
    user=page["users"][0]
    assert another["users"][0]["id"]!=user["id"]
    assert tool("get_user",user_id=user["id"])["user"]["name"]==user["name"]
    assert tool("read_user_profile",user_id=user["id"])["profile"]==user["profile"]
    assert tool("search_users",query=user["name"])["users"]
    root=tool("send_message",channel_id=cid,text="Synthetic memo")
    via_http=call("slack","GET","/conversations.history?channel="+cid,200,None)
    assert any(m["ts"]==root["ts"] for m in via_http["messages"])
    reply=call("slack","POST","/chat.postMessage",200,{"channel":cid,"thread_ts":root["ts"],"text":"HTTP reply"})
    assert [r["ts"] for r in tool("read_thread",channel_id=cid,thread_ts=root["ts"])["messages"]]==[root["ts"],reply["ts"]]
    assert tool("read_channel",channel_id=cid)["messages"][0]["ts"]==root["ts"]
    for op in ("search_messages","search_messages_and_files","search_public","search_public_and_private"):
        matches=tool(op,query='in:launch "HTTP reply"')["messages"]
        assert len(matches)==1 and matches[0]["ts"]==reply["ts"]
    assert tool("search_files",query="nonexistent")["files"]==[]
    tool("send_message_draft",channel_id=cid,text="Draft only")
    tool("schedule_message",channel_id=cid,text="Later only",post_at=2051222400)
    assert not tool("search_messages",query="only")["messages"]
    canvas=tool("create_canvas",title="Plan",content="Before")
    tool("update_canvas",canvas_id=canvas["canvas_id"],content="After")
    assert tool("read_canvas",canvas_id=canvas["canvas_id"])["canvas"]["content"]=="After"
    assert rpc("tools/call",{"name":"slack_send_message","arguments":{"channel_id":"no-such-channel","text":"denied"}})["result"]["isError"]


def google_docs(call):
    def api(method,path,status=200,body=None):
        return call("google-docs",method,"/v1/documents"+path,status,body)
    def text(doc):
        return "".join(x["textRun"]["content"] for p in doc["body"]["content"] if "paragraph" in p for x in p["paragraph"]["elements"])
    doc=api("POST","",200,{"title":"Notes","text":"ignored on create"})
    assert text(doc)=="\n"
    key="/"+doc["documentId"]
    def update(seq, status=200, rev=None):
        return api("POST",key+":batchUpdate",status,{"requests":seq, "writeControl":{"requiredRevisionId":rev} if rev else {}})
    def insert(i,s):
        return {"insertText":{"location":{"index":i},"text":s}}
    span={"startIndex":2,"endIndex":4}
    result=update([insert(1,"中😀文\nReview now"),{"updateTextStyle":{"range":span,"textStyle":{"bold":True},"fields":"bold"}},
                   {"createNamedRange":{"name":"symbol","range":span}}],rev=doc["revisionId"])
    saved=api("GET",key)
    assert saved["revisionId"]==result["writeControl"]["requiredRevisionId"] and text(saved)=="中😀文\nReview now\n"
    assert saved["body"]["content"][1]["paragraph"]["elements"][1]["textRun"]=={"content":"😀","textStyle":{"bold":True}}
    update([insert(1,"should roll back"),{"deleteContentRange":{"range":{"startIndex":2,"endIndex":490}}}],400)
    update([insert(3,"bad surrogate boundary")],400)
    update([insert(1,"stale")],400,doc["revisionId"])
    assert api("GET",key)==saved
    change={"replaceAllText":{"containsText":{"text":"review","matchCase":False},"replaceText":"Read"}}
    r=update([change,{"replaceNamedRangeContent":{"namedRangeId":result["replies"][2]["createNamedRange"]["namedRangeId"],"text":"好"}}])
    assert r["replies"][0]["replaceAllText"]["occurrencesChanged"]==1
    assert text(api("GET",key))=="中好文\nRead now\n"
    assert "tabs" in api("GET",key+"?includeTabsContent=true")
    api("GET","/missing",404)


def google_sheets(call):
    def api(method,path,status=200,body=None):
        return call("google-sheets",method,"/v4/spreadsheets"+path,status,body)
    doc=api("POST","",200,{"properties":{"title":"Review"},"sheets":[{"properties":{"title":"My Data"}}]})
    key="/"+doc["spreadsheetId"]
    base=key+"/values/%27My%20Data%27%21"
    start=base+"A1"
    r=api("PUT",start+"?valueInputOption=RAW",200,{"values":[["owner","count"],["A",2]]})
    assert r["updatedCells"]==4
    result=api("POST",base+"A:B:append?valueInputOption=USER_ENTERED",200,{"values":[["B","3"]]})
    assert result["updates"]["updatedRange"]=="'My Data'!A3:B3"
    assert api("GET",base+"A1:B3?majorDimension=COLUMNS&valueRenderOption=UNFORMATTED_VALUE")["values"]==[["owner","A","B"],["count",2,3]]
    assert api("GET",key+"/values:batchGet?ranges=A1&ranges=B2")["valueRanges"][1]["values"]==[["2"]]
    edits={"valueInputOption":"RAW","data":[{"range":"A1","values":[["Updated"]]},{"range":"Z99999","values":[[43]]}]}
    api("POST",key+"/values:batchUpdate",400,edits)
    assert api("GET",start)["values"]==[["owner"]]
    edits["data"][1]["range"]="B2"
    assert api("POST",key+"/values:batchUpdate",200,edits)["totalUpdatedCells"]==2
    api("POST",base+"B2:clear",200,{})
    assert not api("GET",base+"B2").get("values")
    api("POST",key+"/values:batchClear",200,{"ranges":["A2","A3"]})
    api("PUT",start+"?valueInputOption=USER_ENTERED",400,{"values":[["=NOW()"]]})
    add={"addSheet":{"properties":{"title":"Next"}}}
    api("POST",key+":batchUpdate",400,{"requests":[add,add]})
    assert len(api("GET",key)["sheets"])==1
    new=api("POST",key+":batchUpdate",200,{"requests":[add]})["replies"][0]["addSheet"]["properties"]
    assert new["index"]==1
    api("POST",key+":batchUpdate",200,{"requests":[{"deleteSheet":{"sheetId":new["sheetId"]}}]})
    assert api("GET",key+"?includeGridData=true")["sheets"][0]["data"][0]["rowData"][0]["values"][0]["effectiveValue"]=={"stringValue":"Updated"}


def google_slides(call):
    def api(method,path,status=200,body=None):
        return call("google-slides",method,"/v1/presentations"+path,status,body)
    deck=api("POST","",200,{"title":"Updates"})
    base="/"+deck["presentationId"]
    def update(items,status=200):
        return api("POST",base+":batchUpdate",status,{"requests":items})
    slide={"createSlide":{"objectId":"slide1","slideLayoutReference":{"predefinedLayout":"TITLE_AND_BODY"},
            "placeholderIdMappings":[{"layoutPlaceholder":{"type":"TITLE","index":0},"objectId":"heading"}]}}
    shape={"createShape":{"objectId":"box_123","shapeType":"TEXT_BOX","elementProperties":{"pageObjectId":"slide1"}}}
    insert={"insertText":{"objectId":"box_123","text":"文😀字"}}
    result=update([slide,shape,insert,{"createSlide":{"objectId":"slide2"}}])
    assert result["replies"]==[{"createSlide":{"objectId":"slide1"}},{"createShape":{"objectId":"box_123"}},{},{"createSlide":{"objectId":"slide2"}}]
    before=api("GET",base)
    update([{"deleteObject":{"objectId":"box_123"}},slide],400)
    update([{"insertText":{"objectId":"box_123","text":"invalid","insertionIndex":2}}],400)
    assert api("GET",base)==before
    changed=update([{"deleteText":{"objectId":"box_123","textRange":{"type":"FIXED_RANGE","startIndex":1,"endIndex":3}}},
                    {"replaceAllText":{"containsText":{"text":"文字","matchCase":True},"replaceText":"Text"}},
                    {"updateSlidesPosition":{"slideObjectIds":["slide2"],"insertionIndex":0}}])
    assert changed["replies"][1]["replaceAllText"]["occurrencesChanged"]==1
    assert [x["objectId"] for x in api("GET",base)["slides"]]==["slide2","slide1"]
    page=api("GET",base+"/pages/slide1")
    assert page["pageElements"][-1]["shape"]["text"]["textElements"][-1]["textRun"]["content"]=="Text\n"
    update([{"deleteObject":{"objectId":"slide1"}}])
    api("GET",base+"/pages/slide1",404)


def google_drive(call):
    def drive(method, path="", data=None, code=200):
        return call("google-drive", method, "/drive/v3/files"+path, code, data)
    folder = drive("POST", data={"name":"Team","mimeType":"application/vnd.google-apps.folder"})["id"]
    first, second = [
        drive("POST",data={"name":name,"parents":[folder],"mimeType":"text/plain"})["id"]
        for name in ("Alpha", "Beta")
    ]
    where = quote(f"'{folder}' in parents and trashed = false and (name contains 'Al' or name = 'Beta')")
    q = "?q="+where+"&orderBy=name&pageSize=1&fields=nextPageToken,files(id,name)"
    result = drive("GET", q)
    assert result["files"] == [{"name":"Alpha","id":first}]
    assert drive("GET",q+"&pageToken="+result["nextPageToken"]) == {"files":[{"id":second,"name":"Beta"}]}
    drive("GET","?q=name%20matches%20%27foo%27",code=400)
    drive("GET","?pageToken=foreign",code=400)
    drive("PATCH","/"+folder+"?removeParents=root&addParents="+folder,{"name":"Cycle"},400)
    assert drive("GET","/"+folder)["name"]=="Team"
    drive("PATCH","/"+first+"?addParents=root",{"starred":True},400)
    assert drive("GET","/"+first+"?fields=parents,starred")=={"parents":[folder],"starred":False}
    for day, ident in enumerate([first,second],1):
        drive("PATCH","/"+ident,{"viewedByMeTime":"2026-12-0%dT12:00:00Z"%day})
    drive("GET","/"+first)
    assert drive("GET","?q="+where+"&orderBy=viewedByMeTime%20desc")["files"][0]["id"]==second
    perms="/"+first+"/permissions"
    entry=drive("POST",perms+"?sendNotificationEmail=false",{"type":"user","role":"reader","emailAddress":"reader@example.test"})
    pid=entry["id"]
    drive("GET","/"+second+"/permissions/"+pid,code=404)
    drive("PATCH",perms+"/"+pid,{"role":"owner"},400)
    assert drive("GET",perms+"/"+pid)["role"]=="reader"
    assert drive("PATCH",perms+"/"+pid,{"role":"writer"})["role"]=="writer"
    assert len(drive("GET",perms)["permissions"])==2
    drive("DELETE",perms+"/"+pid,code=204)
    assert len(drive("GET",perms)["permissions"])==1
    drive("PATCH","/"+first+"?removeParents="+folder+"&addParents=root",{"name":"Moved"})
    drive("DELETE","/"+folder,code=204)
    drive("GET","/"+second,code=404)
    assert drive("GET","/"+first)["name"]=="Moved"


def directory(call):
    def api(method,path,expected=200,body=None):
        return call("google-workspace",method,"/admin/directory/v1/"+path,expected,body)
    assert api("GET","customers/my_customer")["customerDomain"]=="example.test"
    assert api("GET","customer/my_customer/domains")["domains"][0]["isPrimary"]
    api("GET","users",400)
    assert api("GET","users?customer=my_customer")["users"]==[]
    one=api("POST","groups",200,{"email":"one@example.test","name":"First"})
    two=api("POST","groups",200,{"email":"two@example.test","name":"Second"})
    api("POST","groups",409,{"email":"ONE@example.test"})
    first,second=["groups/"+r["id"] for r in (one,two)]
    api("POST",first+"/members",200,{"email":"two@example.test","role":"MEMBER"})
    api("POST",second+"/members",400,{"email":"one@example.test"})
    assert api("GET",second)["directMembersCount"]=="0"
    assert api("GET",first+"/hasMember/"+two["id"])["isMember"]
    assert api("GET","groups/one%40example.test")["directMembersCount"]=="1"
    api("PATCH",second,200,{"email":"renamed@example.test"})
    assert api("GET",first+"/members")["members"][0]["email"]=="renamed@example.test"
    api("DELETE",second,204)
    assert not api("GET",first+"/members")["members"]
    api("DELETE",first,204)


def attio(call):
    def api(method,path,data=None,code=200):
        return call("attio",method,"/v2"+path,code,data)
    def values(**fields):
        return {"data":{"values":fields}}
    people="/objects/people/records"
    companies="/objects/companies/records"
    assert {item["api_slug"] for item in api("GET","/objects")["data"]}=={"companies","people","deals"}
    email="alex@example.test"
    def link(domain):
        return dict(target_object="companies",target_record_reference={
            "match":{"domains":[{"domain":domain}]},"if_unmatched":"create","create":{"name":"Example"}})
    supplied=values(name="Alex Wu",email_addresses=[email],company=[link("example.test")])
    person=api("POST",people,supplied)["data"]
    identity=person["id"]["record_id"]
    target=people+"/"+identity
    company=person["values"]["company"][0]["target_record_id"]
    assert api("GET",companies+"/"+company)["data"]["values"]["name"][0]["value"]=="Example"
    api("POST",people,values(company=[link("should-rollback.test")],email_addresses=[email.upper()]),409)
    assert len(api("POST",companies+"/query",{})["data"])==1
    api("GET",companies+"/"+identity,code=404)
    match=people+"?matching_attribute=email_addresses"
    assert api("PUT",match,values(email_addresses=[email],job_title="Lead"))["data"]["id"]==person["id"]
    api("PATCH",target,values(email_addresses=["ops@example.test"]))
    row=api("GET",target)["data"]
    assert [x["email_address"] for x in row["values"]["email_addresses"]]==[email,"ops@example.test"]
    api("PUT",target,values(email_addresses=[email]))
    result=api("POST",people+"/query",{"filter":{"$and":[{"name":{"full_name":{"$contains":"alex"}}},
        {"email_addresses":{"email_address":{"$eq":email}}}]},"limit":1})["data"]
    assert len(result)==1 and len(result[0]["values"]["email_addresses"])==1
    api("POST",people+"/query",{"filter":{"name":{"$unsupported":True}}},400)
    note=api("POST","/notes",{"data":{"parent_object":"people","parent_record_id":identity,
        "title":"Demo","format":"markdown","content":"# Pilot"}})["data"]
    assert note["content_plaintext"]=="Pilot"
    assert api("GET","/notes?parent_record_id="+identity)["data"]==[note]
    task=api("POST","/tasks",{"data":{"format":"plaintext","content":"Follow up",
        "linked_records":[email,"example.test"],"is_completed":False,"assignees":[]}})["data"]
    assert [r["target_record_id"] for r in task["linked_records"]]==[identity,company]
    api("PATCH","/tasks/"+task["id"]["task_id"],{"data":{"is_completed":True}})
    assert api("GET","/tasks?is_completed=true")["data"][0]["is_completed"]
    api("DELETE",target)
    api("GET",target,code=404)
    assert not api("GET","/notes?parent_record_id="+identity)["data"]
    assert len(api("GET","/tasks")["data"][0]["linked_records"])==1


def loops(call):
    def api(verb,path,body=None,code=200,idem=None):
        return call("loops",verb,"/api/v1/"+path,code,body,idem)
    assert api("GET","api-key")["success"]
    assert not api("GET","lists")
    api("POST","contacts/properties",{"name":"amount","type":"number"})
    assert api("GET","contacts/properties?type=custom")[0]["key"]=="amount"
    one={"email":"one@example.test","userId":"first","amount":1,"subscribed":False}
    created=api("POST","contacts/create",one)
    api("POST","contacts/create",one,409)
    other={"email":"second@example.test","userId":"second"}
    api("PUT","contacts/update",other)
    api("PUT","contacts/update",dict(other,userId="first"),409)
    target="contacts/find?userId=first"
    assert api("GET",target)[0]["email"]==one["email"]
    change={"userId":"first","email":"renamed@example.test"}
    assert api("PUT","contacts/update",change)["id"]==created["id"]
    assert not api("GET","contacts/find?email=one%40example.test")
    event={"eventName":"renew","eventProperties":{"months":2},"amount":5,"userId":"first"}
    token="loops-retry-test-1"
    api("POST","events/send",dict(event,amount="five"),400,token)
    assert api("GET",target)[0]["amount"]==1
    api("POST","events/send",event,200,token)
    api("POST","events/send",dict(event,amount=10),409,token)
    api("POST","events/send",event,400,"x"*101)
    updated=api("GET",target)[0]
    assert updated["amount"]==5 and "months" not in updated and updated["subscribed"] is False
    api("POST","contacts/delete",change,400)
    api("POST","contacts/delete",{"userId":"first"})
    assert not api("GET",target)
    assert not api("GET","transactional-emails")["data"]
    api("POST","transactional",{"email":one["email"],"transactionalId":"missing"},404)


def microsoft(call):
    def api(method,path,data=None,code=200):
        return call("microsoft",method,"/v1.0/"+path,code,data)
    actor=api("GET","me?$select=id,mail")
    assert set(actor)=={"id","mail"}
    assert api("GET","users/"+actor["id"]+"/mailFolders/inbox")["totalItemCount"]==0
    folders="me/mailFolders"
    first=api("GET",folders+"?$top=2&$count=true")
    assert first["@odata.count"]==6 and len(first["value"])==2
    second=call("microsoft","GET",first["@odata.nextLink"],200,None)
    assert len({r["id"] for r in first["value"]+second["value"]})==4
    custom=api("POST",folders,{"displayName":"Follow-up"},201)
    api("POST",folders,{"displayName":"follow-up"},409)
    child=api("POST",folders+"/"+custom["id"]+"/childFolders",{"displayName":"Review","isHidden":True},201)
    base=folders+"/"+custom["id"]
    assert api("GET",base)["childFolderCount"]==1
    assert not api("GET",base+"/childFolders")["value"]
    assert api("GET",base+"/childFolders?includeHiddenFolders=true")["value"]==[child]
    messages="me/messages"
    draft=api("POST",messages,{"subject":"Report","body":{"contentType":"text","content":"First"}},201)
    target=messages+"/"+draft["id"]
    api("POST",target+"/send",code=400)
    assert api("GET",folders+"/drafts")["totalItemCount"]==1
    to={"emailAddress":{"address":"synthetic@example.test"}}
    api("PATCH",target,{"toRecipients":[to],"subject":"Update"})
    api("POST",target+"/send",code=202)
    api("GET",target,code=404)
    sent=api("GET",folders+"/sentitems/messages?$filter=subject%20eq%20%27Update%27")["value"][0]
    assert sent["conversationId"]==draft["conversationId"] and not sent["isDraft"]
    sent_path=messages+"/"+sent["id"]
    api("PATCH",sent_path,{"subject":"Cannot edit a sent message"},400)
    api("POST",sent_path+"/move",{"destinationId":"unknown"},404)
    assert api("GET",folders+"/sentitems")["totalItemCount"]==1
    moved=api("POST",sent_path+"/move",{"destinationId":custom["id"]},201)
    assert moved["id"]!=sent["id"]
    api("GET",sent_path,code=404)
    api("DELETE",messages+"/"+moved["id"],code=204)
    assert api("GET",folders+"/deleteditems")["totalItemCount"]==1
    api("POST","me/sendMail",{"message":{"subject":"No copy","toRecipients":[to]},"saveToSentItems":False},202)
    assert not api("GET",folders+"/sentitems/messages")["value"]


def onedrive(call):
    import base64
    def api(verb,path,body=None,code=200):
        return call("onedrive",verb,"/v1.0/me/drive"+path,code,body)
    assert api("GET","")["driveType"]=="business"
    root="/root/children"
    folder=api("POST",root,{"name":"Reports","folder":{}},201)
    api("POST",root,{"name":"REPORTS","folder":{}},409)
    moved=api("POST",root,{"name":"Reports","folder":{},"@microsoft.graph.conflictBehavior":"rename"},201)
    assert moved["name"]!="Reports"
    listing=api("GET",root+"?$top=1&$select=id")
    assert listing["value"]==[{"id":folder["id"]}]
    assert call("onedrive","GET",listing["@odata.nextLink"],200,None)["value"]==[{"id":moved["id"]}]
    data=bytes(range(256))
    path="/root:/Reports/test%20file.bin:/content"
    upload=api("PUT",path,data,201)
    assert upload["size"]==len(data)
    target="/items/"+upload["id"]
    assert base64.b64decode(api("GET",target+"/content")["content_base64"])==data
    changed=api("PUT",target+"/content",b"")
    assert changed["eTag"]!=upload["eTag"] and api("GET",path)=={"content_base64":""}
    grant=api("POST",target+"/invite",{"roles":["read"],"recipients":[{"email":"guest@example.test"}],"sendInvitation":False})["value"][0]
    perms=target+"/permissions"
    assert api("GET",perms)["value"]==[grant]
    pid=perms+"/"+grant["id"]
    api("PATCH",pid,{"roles":["write"]})
    assert api("GET",pid)["roles"]==["write"]
    api("DELETE",pid,code=204)
    assert not api("GET",perms)["value"]
    folder_path="/items/"+folder["id"]
    nested=api("POST",folder_path+"/children",{"name":"Inner","folder":{}},201)
    api("PATCH",folder_path,{"parentReference":{"id":nested["id"]}},400)
    assert api("GET",folder_path)["parentReference"]["id"]=="root"
    api("PATCH",target,{"name":"Renamed.bin","parentReference":{"id":moved["id"]}})
    api("DELETE",folder_path,code=204)
    api("GET",path,code=404)
    assert api("GET",target)["name"]=="Renamed.bin"
    api("DELETE","/items/"+moved["id"],code=204)
    api("GET",target,code=404)


def excel_seed():
    return {"files":[{"id":"budget","name":"ZZ budget.xlsx",
                      "worksheets":{"Plan":[["Item","Qty"],["A",2],["B",3],["Total","=SUM(B2:B3)*2"]]}}]}


def excel(call,linked=False):
    import base64
    import io
    import zipfile
    from xml.etree import ElementTree
    base="/v1.0/me/drive/items/budget"
    def book(method,path,body=None,status=200,session=None):
        return call("excel",method,base+"/workbook/"+path,status,body,workbook=session)
    def download():
        raw=call("onedrive","GET",base+"/content",200,None)
        return base64.b64decode(raw["content_base64"])
    sheets="worksheets"
    def area(ref):
        return "worksheets/Plan/range(address='"+ref+"')"
    def total(session=None):
        return book("GET",area("B4"),session=session)["values"][0][0]
    assert book("GET",sheets)["value"][0]["name"]=="Plan"
    assert total()==10
    if linked:
        initial=download()
    temp=book("POST","createSession",{"persistChanges":False},201)["id"]
    book("PATCH",area("B2:B3"),{"values":[[7],[None]]},session=temp)
    assert total(temp)==20 and total()==10
    if linked:
        assert download()==initial
    book("POST","closeSession",status=204,session=temp)
    book("GET",area("B4"),status=404,session=temp)
    session=book("POST","createSession",{"persistChanges":True},201)["id"]
    book("PATCH",area("B2:B3"),{"values":[[6],[5]]},session=session)
    assert total()==22
    book("PATCH",area("B2:B3"),{"values":[[0],[]]},400,session)
    book("PATCH",area("B2"),{"formulas":[["=B4"]]},400,session)
    book("PATCH",area("B2"),{"formulas":[["=INVALID(1)"]]},400,session)
    assert total()==22
    book("POST","closeSession",status=204,session=session)
    sheet=book("POST","worksheets/add",{"name":"Next"},201)
    book("PATCH","worksheets/"+sheet["id"],{"position":0,"name":"Added"})
    assert book("GET","worksheets/Added")["position"]==0
    book("DELETE","worksheets/Added",status=204)
    book("DELETE","worksheets/Plan",status=400)
    if linked:
        raw=download()
        assert raw!=initial
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            xml=ElementTree.fromstring(archive.read("xl/worksheets/sheet1.xml"))
            cell=xml.find(".//{*}c[@r='B4']")
            assert cell.find("{*}v").text=="22" and cell.find("{*}f").text=="SUM(B2:B3)*2"
        call("onedrive","PATCH",base,200,{"name":"New.xlsx"})
        assert total()==22
        call("onedrive","PUT",base+"/content",200,b"replacement")
        book("GET",sheets,status=404)
        assert download()==b"replacement"


def dropbox(call):
    import base64
    import hashlib
    def api(action, body=None, status=200, arg=None):
        return call("dropbox","POST","/2/files/"+action,status,body,dbx=arg)
    path="/Reports/Final.bin"
    data=b"\xff\x00\xfe\x04"
    api("create_folder_v2",{"path":"/Reports"})
    first=api("upload",data,arg={"path":path})
    assert first["content_hash"]==hashlib.sha256(hashlib.sha256(data).digest()).hexdigest()
    page=api("list_folder",{"path":"","recursive":True,"limit":1})
    assert page["has_more"] and page["entries"][0][".tag"]=="folder"
    following=api("list_folder/continue",{"cursor":page["cursor"]})
    assert following["entries"]==[first] and not following["has_more"]
    api("list_folder/continue",{"cursor":"foreign"},409)
    api("upload",b"wrong",409,{"path":path,"content_hash":"0"*64})
    api("upload",b"wrong",400,{"path":path,"unknown":"invalid"})
    api("upload",b"wrong",400,{"path":"/../outside"})
    arg={"path":path.lower(),"mode":{".tag":"update","update":first["rev"]}}
    second=api("upload",b"changed",arg=arg)
    assert second["id"]==first["id"] and second["rev"]!=first["rev"]
    assert api("upload",b"stale",409,arg)["error"]["reason"][".tag"]=="conflict"
    assert api("get_metadata",{"path":first["id"]})==second
    assert api("list_revisions",{"path":path})["entries"]==[second,first]
    api("restore",{"path":path,"rev":first["rev"]})
    assert base64.b64decode(api("download",arg={"path":first["id"]})["content_base64"])==data
    copy=api("copy_v2",{"from_path":"/Reports","to_path":"/Copy"})["metadata"]
    api("move_v2",{"from_path":copy["id"],"to_path":"/Copy/Nested"},409)
    api("move_v2",{"from_path":copy["id"],"to_path":"/Archive"})
    search=api("search_v2",{"query":"Final","options":{"max_results":1}})
    assert search["has_more"]
    assert api("search/continue_v2",{"cursor":search["cursor"]})["matches"][0]["metadata"]["metadata"]["path_lower"]=="/archive/final.bin"
    api("delete_v2",{"path":"/Reports"})
    api("get_metadata",{"path":path},409)
    delta=api("list_folder/continue",{"cursor":following["cursor"]})
    while delta["has_more"]:
        delta=api("list_folder/continue",{"cursor":delta["cursor"]})
    assert delta["entries"][0][".tag"]=="deleted"
    assert base64.b64decode(api("download",arg={"path":"/Archive/Final.bin"})["content_base64"])==data


def linear_seed():
    return {"teams":[{"key":"ENG","name":"Engineering"},{"key":"OPS","name":"Operations"}],
            "projects":[{"name":"Rollout","team_key":"ENG"}],
            "users":[{"name":"Viewer","id":"me","email":"agent@example.test","is_me":True},
                     {"name":"Other","id":"other","email":"other@example.test"}],
            "issues":[{"team_key":"ENG","title":"Review","priority":2,"labels":["bug"]}],
            "comments":[{"issue_identifier":"ENG-1","id":"root","user_id":"other","body":"Review this"}]}


def linear(call):
    def query(doc,variables=None,fail=False):
        result=call("linear","POST","/graphql",200,{"query":doc,"variables":variables or {}})
        assert bool(result.get("errors"))==fail, result
        return result["data"]
    def rpc(method,args,ro=False):
        return call("linear","POST","/mcp/readonly" if ro else "/mcp",200,
                    {"id":1,"jsonrpc":"2.0","method":method,"params":args})
    def tool(name,ro=False,**args):
        return rpc("tools/call",{"name":name,"arguments":args},ro)
    fields=query('query X { viewer { name } teams { nodes { ...T } } } fragment T on Team { key id states { nodes { id name } } }')
    eng=next(t for t in fields["teams"]["nodes"] if t["key"]=="ENG")
    other=next(t for t in fields["teams"]["nodes"] if t["key"]=="OPS")
    assert fields["viewer"]["name"]=="Viewer"
    assert len(rpc("tools/list",{})["result"]["tools"])==11
    assert len(rpc("tools/list",{},True)["result"]["tools"])==9
    create='mutation Write($input: IssueCreateInput!) { a:issueCreate(input:$input) { success issue { id identifier team { key } } } }'
    query(create,{"input":{"teamId":eng["id"],"stateId":other["states"]["nodes"][0]["id"],"title":"Wrong team"}},True)
    item=query(create,{"input":{"teamId":eng["id"],"title":"Update","priority":3}})["a"]["issue"]
    assert item["identifier"]=="ENG-2" and item["team"]["key"]=="ENG"
    assert tool("save_issue",True,id=item["id"],priority=4)["error"]["code"]==-32602
    assert tool("get_issue",True,id="ENG-2")["result"]["structuredContent"]["priority"]==3
    assert not tool("save_issue",id=item["id"],state="Done",assignee="me",labels=["bug"])["result"]["isError"]
    assert tool("save_comment",issueId=item["id"],parentId="root",body="Invalid parent")["result"]["isError"]
    assert tool("save_comment",id="root",body="Forged")["result"]["isError"]
    assert not tool("save_comment",issueId=item["id"],body="Reviewed")["result"]["isError"]
    info=query('{ issue(id:"ENG-2"){state{name} assignee{name} labels{nodes{name}} comments{nodes{body}} completedAt} }')["issue"]
    assert info["completedAt"] and info["state"]["name"]=="Done" and info["assignee"]["name"]=="Viewer"
    assert info["labels"]["nodes"]==[{"name":"bug"}] and info["comments"]["nodes"]==[{"body":"Reviewed"}]
    req='query Page($cursor:String) { issues(first:1,after:$cursor,filter:{team:{key:{eq:"ENG"}}}){nodes{identifier} pageInfo{hasNextPage endCursor}}}'
    first=query(req)["issues"]
    assert first["pageInfo"]["hasNextPage"]
    last=query(req,{"cursor":first["pageInfo"]["endCursor"]})["issues"]
    assert not last["pageInfo"]["hasNextPage"] and last["nodes"]!=first["nodes"]
    query(req,{"cursor":"foreign"},True)
    query('mutation { issueUpdate(id:"ENG-2",input:{priority:1}){issue{unsupported}} }',fail=True)
    query('query { issueUpdate(id:"ENG-2",input:{priority:1}){success} }',fail=True)
    query('{ issue(id:"ENG-2") { ...Loop } } fragment Loop on Issue { ...Loop }',fail=True)
    assert query('{issue(id:"ENG-2"){priority}}')["issue"]["priority"]==3


def resend(call):
    def api(verb,path,data=None,status=200,key=None):
        return call("resend",verb,path,status,data,idem=key)
    payload={"from":"Example <onboarding@resend.dev>","to":"delivered@resend.dev","text":"Hello","subject":"Example"}
    msg=api("POST","/emails",payload,key="synthetic")
    assert api("POST","/emails",payload,key="synthetic")==msg
    assert api("POST","/emails",dict(payload,subject="changed"),409,"synthetic")["name"]=="invalid_idempotent_request"
    assert api("GET","/emails/"+msg["id"])["last_event"]=="delivered"
    api("POST","/emails/batch",[payload,dict(payload,to="invalid")],422)
    assert len(api("GET","/emails")["data"])==1
    batch=api("POST","/emails/batch",[dict(payload,to="bounced+1@resend.dev"),dict(payload,to="complained@resend.dev")])
    assert [api("GET","/emails/"+v["id"])["last_event"] for v in batch["data"]]==["bounced","complained"]
    first=api("GET","/emails?limit=2")
    assert first["has_more"] and api("GET","/emails?after="+first["data"][-1]["id"])["data"][0]["id"]==msg["id"]
    domain=api("POST","/domains",{"name":"example.test","status":"verified"})["id"]
    api("POST","/domains/"+domain+"/verify",{})
    assert api("GET","/domains/"+domain)["status"]=="pending"
    api("POST","/emails",{**payload,"from":"test@example.test"},403)
    api("POST","/emails",dict(payload,attachments=[{"path":"https://invalid.test"}]),422)
    seg=api("POST","/segments",{"name":"Demo"})["id"]
    topic=api("POST","/topics",{"name":"Changes","default_subscription":"opt_in"})["id"]
    api("POST","/contact-properties",{"key":"seats","type":"number"})
    person=api("POST","/contacts",{"email":"reader@example.test","properties":{"seats":2}})["id"]
    api("PATCH","/contacts/"+person,{"properties":{"seats":"two"}},422)
    assert api("GET","/contacts/reader%40example.test")["properties"]=={"seats":{"value":2,"type":"number"}}
    api("POST","/contacts/"+person+"/segments/"+seg,{})
    assert api("GET","/segments/"+seg+"/contacts")["data"][0]["id"]==person
    api("PATCH","/contacts/"+person+"/topics",[{"id":topic,"subscription":"opt_out"}])
    assert api("GET","/contacts/"+person+"/topics")["data"][0]["subscription"]=="opt_out"
    api("DELETE","/contacts/"+person+"/segments/"+seg)
    assert api("GET","/segments/"+seg+"/contacts")["data"]==[]
    api("DELETE","/contacts/"+person)
    api("GET","/contacts/"+person,status=404)
