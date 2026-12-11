import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from twins import workspace
from twins.catalog import Catalog, MAX_STATE_BYTES
from twins.errors import Problem


class CatalogTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = Catalog()

    def test_runtime_uses_existing_rules_and_does_not_mutate_seed(self):
        base = self.catalog.baseline("slack", {"messages": []})
        new, event, (status, _, _) = self.catalog.call("slack", base, "POST", "/chat.postMessage",
                                           "application/json", b'{"channel":"C1","text":"first"}')
        self.assertEqual(status, 200)
        self.assertEqual(base["collections"]["messages"], [])
        self.assertNotIn("headers", event)
        self.assertEqual(new["collections"]["messages"][0]["text"], "first")

    def test_mail_suppression_and_opt_out_are_independent_of_transactional_retries(self):
        seed={"segments":[{"id":"s","name":"Demo"}],"topics":[{"id":"t","name":"News"}],
              "contacts":[{"email":"a@example.test","segments":["s"]},
                          {"email":"b@example.test","segments":["s"],"unsubscribed":True},
                          {"email":"c@example.test","segments":["s"],"topics":[{"id":"t","subscription":"opt_out"}]}],
              "suppressions":[{"email":"blocked@example.test"}],
              "webhooks":[{"endpoint":"https://example.test/mail","events":["email.delivered","email.suppressed"]}]}
        original=self.catalog.baseline("resend",seed)
        state=original
        def post(path,body,key=None,expected=200):
            nonlocal state
            state,event,(code,result,_) = self.catalog.call("resend",state,"POST",path,"application/json",
                                                          json.dumps(body).encode(),retry_key=key)
            self.assertEqual(code,expected,result)
            return result,event["operation"]
        mail={"from":"onboarding@resend.dev","subject":"Hello","text":"News"}
        broadcast,_=post("/broadcasts",dict(mail,segment_id="s",topic_id="t"))
        post("/broadcasts/"+broadcast["id"]+"/send",{})
        self.assertEqual([m["to"] for m in state["collections"]["emails"]],[["a@example.test"]])
        response,_=post("/emails",dict(mail,to="blocked@example.test"),"one")
        self.assertEqual(post("/emails",dict(mail,to="blocked@example.test"),"one"),(response,None))
        post("/emails",dict(mail,to="other@example.test"),"one",409)
        self.assertEqual([e["type"] for e in state["collections"]["notifications"]],["email.delivered","email.suppressed"])
        self.assertTrue(all(not e["delivered"] for e in state["collections"]["notifications"]))
        self.assertEqual(original["collections"]["emails"],[])
        self.assertEqual(len(state["collections"]["emails"]),2)

    def test_prepared_presentation_is_initial_state_and_not_an_agent_write(self):
        request = {"createSlide":{"objectId":"start","slideLayoutReference":{"predefinedLayout":"TITLE_AND_BODY"}}}
        seed = {"presentations":[{"title":"Example","requests":[request]}]}
        state = self.catalog.baseline("google-slides",seed)
        deck = state["collections"]["presentations"][0]
        self.assertEqual(len(deck["slides"][0]["pageElements"]),2)
        self.assertNotIn("requests",deck)
        self.assertNotIn("slides",seed["presentations"][0])
        seed["presentations"][0]["requests"].append(request)
        with self.assertRaises(Problem):
            self.catalog.baseline("google-slides",seed)

    def test_permissions_are_checked_before_mutation(self):
        cases = [
            ("google-calendar", {"calendars":[{"id":"shared","accessRole":"reader"}]},
             "POST", "/calendar/v3/calendars/shared/events", b'{"start":{"date":"2027-06-01"},"end":{"date":"2027-06-02"}}'),
            ("discord", {"messages":[{"id":"5","channel_id":"1200000000000000003","author":{"id":"other"}}]},
             "PATCH", "/api/v10/channels/1200000000000000003/messages/5", b'{"content":"tamper"}'),
        ]
        for service, seed, verb, path, body in cases:
            with self.subTest(service=service):
                state = self.catalog.baseline(service, seed)
                after, event, (code, _, _) = self.catalog.call(service, state, verb, path, "application/json", body)
                self.assertEqual((code,event["status"]), (403,403))
                self.assertEqual(after,state)

    def test_drive_seed_and_documents_are_aligned_without_agent_actions(self):
        drive = self.catalog.baseline("google-drive", {
            "principals":[{"user_id":"owner","display_name":"Alex"}],
            "folders":[{"name":"Team","files":[{"name":"Readme","content":"hello"}]}],
            "files":[{"name":"A","id":"dragged","mimeType":"application/vnd.google-apps.document"}]})
        docs = self.catalog.baseline("google-docs", {
            "documents":[{"documentId":"draft","title":"B","text":"Draft"}]})
        states = {"google-drive":drive,"google-docs":docs}
        workspace.prepare(self.catalog, states, MAX_STATE_BYTES)
        self.assertEqual([d["documentId"] for d in docs["collections"]["documents"]],["draft","dragged"])
        self.assertEqual(drive["collections"]["files"][-1]["id"],"draft")
        self.assertEqual(drive["collections"]["principals"][0]["displayName"],"Alex")
        self.assertEqual(drive["counters"],{})
        self.assertEqual(docs["counters"],{})
        path="/drive/v3/files/"+drive["collections"]["files"][2]["id"]+"?alt=media"
        _,_,result=self.catalog.call("google-drive",drive,"GET",path,"",b"")
        self.assertEqual(result,(200,"hello",{"content-type":"text/plain"}))
        docs["collections"]["documents"][0]["title"]="conflict"
        with self.assertRaises(Problem):
            workspace.prepare(self.catalog, states, MAX_STATE_BYTES)

    def test_drive_rejects_cycles_and_rolls_back_identity_collisions(self):
        with self.assertRaises(Problem):
            self.catalog.baseline("google-drive", {
                "files":[{"name":"A","id":"a","mimeType":"application/vnd.google-apps.folder","parents":["a"]}]})
        states = {"google-drive":self.catalog.baseline("google-drive",{
            "files":[{"name":"A","id":"collision"}]}),"google-slides":self.catalog.baseline("google-slides",{})}
        args=("POST","/v1/presentations","application/json",b'{"presentationId":"collision"}')
        changes,event,response=workspace.linked_call(self.catalog,states,"google-slides",args,MAX_STATE_BYTES)
        self.assertEqual((changes,event["status"],response[0]),({},409,409))
        self.assertEqual(states["google-slides"]["collections"]["presentations"],[])

    def test_meet_releases_entries_only_for_attendees_until_expiry(self):
        meet = "google-meet"
        cal = "google-calendar"
        event = {"id":"meet123","calendarId":"primary","summary":"Demo",
                 "start":{"dateTime":"2030-01-01T10:00:00Z"},"end":{"dateTime":"2030-01-01T11:00:00Z"},
                 "conferenceData":{"createRequest":{"requestId":"demo","conferenceSolutionKey":{"type":"hangoutsMeet"}}}}
        cal_state=self.catalog.baseline(cal,{"events":[event]})
        code=cal_state["collections"]["events"][0]["conferenceData"]["conferenceId"]
        conf = {"event_id":"meet123","id":"demo","transcripts":[
            {"id":"t1","available_time":"2030-01-01T11:05:00Z","entries":[
                {"speaker_email":"alex@example.test","text":"First"},
                {"speaker_email":"lee@example.test","text":"Second"}]}]}
        state=self.catalog.baseline(meet,{"clock":[{"now":"2030-01-01T11:01:00Z","viewer":"alex@example.test"}],
                                          "conferences":[conf]})
        workspace.prepare(self.catalog,{meet:state,cal:cal_state},MAX_STATE_BYTES)
        def get(path,status=200):
            result,_,(code,answer,_)=self.catalog.call(meet,state,"GET","/v2/"+path,"",b"")
            self.assertEqual(code,status,(path,answer))
            self.assertEqual(state,result)
            return answer
        self.assertEqual(get("spaces/"+code)["meetingCode"],code)
        path="conferenceRecords/demo/transcripts/t1"
        self.assertEqual(get(path)["state"],"ENDED")
        get(path+"/entries",412)
        time=state["collections"]["clock"][0]
        time["now"]="2030-01-01T11:06:00Z"
        self.assertEqual(get(path)["state"],"FILE_GENERATED")
        result=get(path+"/entries?pageSize=1")
        line=result["transcriptEntries"][0]
        self.assertEqual(line["text"],"First")
        self.assertEqual(get(line["participant"])["signedinUser"]["displayName"],"alex")
        token=result["nextPageToken"]
        self.assertEqual(get(path+"/entries?pageToken="+token)["transcriptEntries"][0]["text"],"Second")
        get("conferenceRecords/demo/participants?pageToken="+token,400)
        get("conferenceRecords/bad/transcripts/t1/entries",404)
        time["viewer"]="outsider@example.test"
        self.assertEqual(get("conferenceRecords")["conferenceRecords"],[])
        get(path+"/entries",404)
        time.update(viewer="alex@example.test",now="2030-01-31T11:00:00Z")
        self.assertEqual(get("conferenceRecords")["conferenceRecords"],[])
        get(path,404)
        with self.assertRaises(Problem):
            workspace.prepare(self.catalog,{meet:self.catalog.baseline(meet,{"conferences":[conf]})},MAX_STATE_BYTES)

    def test_directory_identities_are_tenant_scoped_and_memberships_remain_consistent(self):
        name="google-workspace"
        staff={"name":{"givenName":"Alex","familyName":"Wu"},"primaryEmail":"alex@example.test","aliases":["alias@example.test"]}
        state=self.catalog.baseline(name,{"users":[staff],"groups":[{"email":"team@example.test","members":[{"email":"alex@example.test"}]}]})
        def api(path,status=200,verb="GET",content=b""):
            nonlocal state
            state,event,(code,data,_)=self.catalog.call(name,state,verb,"/admin/directory/v1/"+path,"application/json",content)
            self.assertEqual(code,status,(code,data))
            self.assertNotIn("do-not-retain",str(event))
            return data
        user=api("users/alias%40example.test")
        self.assertEqual(user["name"]["fullName"],"Alex Wu")
        api("users/"+user["id"],400,"PATCH",b'{"password":"do-not-retain"}')
        api("users/"+user["id"],200,"PATCH",b'{"primaryEmail":"new@example.test","suspended":true}')
        member=api("groups/team%40example.test/members/"+user["id"])
        self.assertEqual((member["email"],member["status"]),("new@example.test","SUSPENDED"))
        api("users?customer=another",404)
        api("users/"+user["id"],204,"DELETE")
        self.assertEqual(api("groups/team%40example.test")["directMembersCount"],"0")

    def test_attio_resolves_seed_references_before_the_first_request(self):
        seed={"companies":[{"name":"Example","domains":["example.test"],"primary_location":{"locality":"Paris"}}],
              "people":[{"first_name":"Alex","last_name":"Wu","email":"a@example.test","company_domain":"example.test"}],
              "deals":[{"name":"Trial","stage":"Negotiation","currency":"USD","value":5000,
                        "company_domain":"example.test","people_emails":["a@example.test"]}],
              "notes":[{"person_email":"a@example.test","title":"First","content":"Introduction"}]}
        state=self.catalog.baseline("attio",seed)["collections"]
        company, person, deal=state["records"]
        self.assertEqual(deal["values"]["associated_company"][0]["target_record_id"],company["id"]["record_id"])
        self.assertEqual(state["notes"][0]["parent_record_id"],person["id"]["record_id"])
        self.assertEqual(deal["values"]["associated_people"][0]["target_record_id"],person["id"]["record_id"])
        self.assertEqual(deal["values"]["value"][0]["currency_value"],5000)
        seed["people"][0]["company_domain"]="other.test"
        with self.assertRaises(Problem):
            self.catalog.baseline("attio",seed)

    def test_loops_validates_templates_before_audience_changes_and_deduplication(self):
        seed={"mailing_lists":[{"name":"Weekly","id":"weekly"}],
              "contacts":[{"email":"seen@example.test","mailingLists":{"weekly":True}}],
              "transactional_emails":[{"name":"Notice","id":"notice","published":True,"dataVariables":["code"]}]}
        initial=self.catalog.baseline("loops",seed)
        body=dict(email="new@example.test",transactionalId="notice",addToAudience=True)
        def send(state,data,status):
            updated,entry,reply=self.catalog.call("loops",state,"POST","/api/v1/transactional","application/json",
                                                 json.dumps(data).encode(),"private-retry-key")
            self.assertEqual(reply[0],status)
            self.assertNotIn("private-retry-key",json.dumps([updated,entry]))
            return updated
        self.assertEqual(send(initial,body,400),initial)
        body["dataVariables"]={"code":"123"}
        sent=send(initial,body,200)
        self.assertEqual(send(sent,body,409),sent)
        self.assertEqual(len(sent["collections"]["outbox"]),1)
        self.assertEqual(len(sent["collections"]["contacts"]),2)
        changed,_,reply=self.catalog.call("loops",sent,"PUT","/api/v1/contacts/update","application/json",
                                         b'{"email":"seen@example.test","mailingLists":{"weekly":false}}')
        self.assertEqual(reply[0],200)
        self.assertEqual(changed["collections"]["contacts"][0]["mailingLists"],{})
        seed["contacts"][0]["mailingLists"]["unknown"]=True
        with self.assertRaises(Problem):
            self.catalog.baseline("loops",seed)

    def test_microsoft_delegation_and_reply_cannot_escape_the_mailbox(self):
        seed={"users":[{"object_id":"a","email":"a@example.test"},{"object_id":"b","email":"b@example.test"}],
              "groups":[{"object_id":"sales","display_name":"Sales","members":["a","b"]}],
              "mailboxes":[{"user_id":"a","email_address":"a@example.test","messages":[
                {"alias":"m","body":"Hello","subject":"Pilot","from_address":{"address":"b@example.test"},
                 "reply_to":[{"address":"ops@example.test"}]}]}]}
        state=self.catalog.baseline("microsoft",seed)
        def request(verb,path,status=200,data=None):
            nonlocal state
            state,_,(code,body,_)=self.catalog.call("microsoft",state,verb,"/v1.0/"+path,"application/json",
                                                   json.dumps(data).encode())
            self.assertEqual(code,status,body)
            return body
        self.assertEqual(len(request("GET","groups/sales/members")["value"]),2)
        request("GET","users/b/messages",403)
        request("GET","users/b%40example.test/mailFolders/inbox/messages/m",403)
        self.assertEqual(request("GET","users/a/mailFolders/inbox")["unreadItemCount"],1)
        source=request("PATCH","me/messages/m",200,{"isRead":True})
        self.assertEqual(request("GET","me/mailFolders/inbox")["unreadItemCount"],0)
        reply=request("POST","me/messages/m/createReply",201,{"comment":"Thanks"})
        self.assertEqual(reply["toRecipients"][0]["emailAddress"]["address"],"ops@example.test")
        self.assertEqual(source["conversationId"],reply["conversationId"])
        request("POST","me/messages/"+reply["id"]+"/send",202)
        self.assertEqual(len(state["collections"]["submissions"]),1)
        seed["mailboxes"][0]["user_id"]="b"
        with self.assertRaises(Problem):
            self.catalog.baseline("microsoft",seed)

    def test_onedrive_shared_actor_cannot_edit_a_read_grant_or_view_private_files(self):
        names=["onedrive","microsoft"]
        seed={"microsoft":{"users":[{"id":"sam","mail":"sam@example.test"}]},
              "onedrive":{"files":[{"id":"mine","name":"Mine"},
                            {"id":"secret","name":"Hidden","owner_id":"other"},
                            {"id":"folder","name":"Shared","folder":True,"owner_id":"other",
                             "permissions":[{"user_id":"sam","roles":["read"]}]},
                            {"id":"shared","name":"Example.txt","parent_id":"folder","content_base64":"T0s="}]}}
        state=workspace.baselines(self.catalog,names,seed,MAX_STATE_BYTES)["onedrive"]
        def request(verb,path,body=b"",status=200):
            after,_,(code,data,_)=self.catalog.call("onedrive",state,verb,"/v1.0/me/drive/"+path,
                                                    "application/octet-stream",body)
            self.assertEqual(code,status,data)
            self.assertEqual(after,state)
            return data
        self.assertEqual({r["id"] for r in request("GET","root/children")["value"]},{"mine","folder"})
        self.assertEqual(request("GET","items/shared/content")["content_base64"],"T0s=")
        request("PUT","items/shared/content",b"changed",403)
        request("GET","items/secret/content",status=403)
        request("DELETE","items/folder",status=403)
        request("PUT","root:/Shared/test.txt:/content",b"added",403)
        seed["onedrive"]["identity"]=[{"id":"other"}]
        with self.assertRaises(Problem):
            workspace.baselines(self.catalog,names,seed,MAX_STATE_BYTES)

    def test_excel_respects_drive_permissions_and_rejects_conflicting_files(self):
        names=["onedrive","excel"]
        file={"id":"budget","name":"Budget.xlsx","owner_id":"owner"}
        seed={"onedrive":{"files":[dict(file,permissions=[{"user_id":"user-1","roles":["read"]}])]},
              "excel":{"files":[dict(file,worksheets={"Plan":[["Total",10]]})]}}
        states=workspace.baselines(self.catalog,names,seed,MAX_STATE_BYTES)
        path="/v1.0/me/drive/items/budget/workbook/worksheets"
        _,_,reply=self.catalog.call("excel",states["excel"],"GET",path,"application/json",b"")
        self.assertEqual(reply[0],403)
        seed["onedrive"]["files"][0]["permissions"][0]["roles"]=["write"]
        states=workspace.baselines(self.catalog,names,seed,MAX_STATE_BYTES)
        _,_,reply=self.catalog.call("excel",states["excel"],"GET",path,"application/json",b"")
        self.assertEqual(reply[0],200)
        seed["onedrive"]["files"][0]["name"]="Other.xlsx"
        with self.assertRaises(Problem):
            workspace.baselines(self.catalog,names,seed,MAX_STATE_BYTES)

    def test_admin_routes_cannot_return_engine_evidence(self):
        with self.assertRaises(Problem):
            self.catalog.call("slack", self.catalog.baseline("slack", {}), "GET", "/__standin/ledger", "", b"")

    def test_seed_is_data_only(self):
        for seed in [{"messages":"bad"}, {"routes":[]}, {"headers":{}}, []]:
            with self.subTest(seed=seed), self.assertRaises(Problem):
                self.catalog.baseline("slack", seed)

    def test_dropbox_seed_binary_and_private_header(self):
        opts={"folders":[{"path":"/Folder","files":[{"name":"资料.bin","content_base64":"AAH/"}]}]}
        state=self.catalog.baseline("dropbox",opts)
        def download(data):
            return self.catalog.call("dropbox",state,"POST","/2/files/download","",b"",dropbox_arg=data)
        original=json.dumps({"path":"/folder/资料.bin"})
        _, event, (status, data, headers)=download(original)
        self.assertEqual(status,200)
        self.assertEqual(data["content_base64"],"AAH/")
        self.assertEqual(json.loads(headers["dropbox-api-result"])["name"],"资料.bin")
        self.assertEqual(event["provider_args"],json.loads(original))
        self.assertNotIn("headers",event)
        for bad in [json.dumps({"path":"/file","authorization":"private"}),json.dumps({"path":"/a\x00"}),
                    "X"*4096,json.dumps({"path":"/a","mode":{"unknown":"invalid"}})]:
            after, entry, (status, _, _)=download(bad)
            self.assertEqual(status,400)
            self.assertNotIn("provider_args",entry)
            self.assertEqual(after["collections"],state["collections"])
        with self.assertRaises(Problem):
            self.catalog.baseline("dropbox",{"folders":[{"path":"/Dir","files":[{}]}]})

    def test_unknown_operation_is_a_failed_receipt(self):
        _, event, (status, _, _) = self.catalog.call("notion", self.catalog.baseline("notion", {}),
                                                   "GET", "/unsupported", "", b"")
        self.assertEqual((status, event["status"]), (404, 404))


if __name__ == "__main__":
    unittest.main()
