"""Cross-release rehearsal on a single disposable local Supabase stack.
Only synthetic members. No hosted endpoints, deployment, or live data.
"""
import os,runpy,secrets,subprocess,tempfile,time,uuid,hashlib
from pathlib import Path
HERE=Path(__file__).resolve().parent
ROOT=HERE.parent.parent
H=runpy.run_path(str(HERE/"unified-contact-local-auth.py"))
require,checked,local_config,call,sql=(H[x] for x in ("require","checked_cli_result","local_config","call","sql"))
R=H["REHEARSAL"]
between,inner=R["between"],R["inner_sql"]
INPUTS=HERE/"beta67-release-inputs"
def inputs():
    # Versioned waitlist and exact photo-like draft are already in the integration base.
    # The other two are pinned review inputs from independent PRs, never auto-applied.
    return [
        ROOT/"supabase/release-candidates/20270101075100_event_waitlist.sql",
        ROOT/"supabase/drafts/photo_like_quota_after_insert.sql",
        INPUTS/"20270101084000_unified_contact_on_accept.sql",
        INPUTS/"20270101094000_member_education.sql",
    ]
def baseline():
    for name,expected in {"supabase/release-candidates/20270101075100_event_waitlist.sql":"faee1b5f4ab51454269705f0f2163b034ca97099","supabase/drafts/photo_like_quota_after_insert.sql":"10d0ea1c26ef3d30d0b6f7ac5e7303e80444312f","tests/db/beta67-release-inputs/20270101084000_unified_contact_on_accept.sql":"11b5e2a6870a140434294a6f6ae19c9e0b8e6266","tests/db/beta67-release-inputs/20270101094000_member_education.sql":"74a63fcbc280eaeaf2b8b141d307038b95e53652","tests/db/beta67-release-inputs/member-education-fixture.sql":"423b85d2ded61473f83352a05b699aa7cf7c3c06"}.items():
        data=(ROOT/name).read_bytes()
        require(hashlib.sha1(b'blob '+str(len(data)).encode()+b'\x00'+data).hexdigest()==expected,'Review changed pinned input '+name)
    parts=H["baseline_parts"]()
    wait=(HERE/"event-waitlist-release-fixture.sql").read_text()
    likes=(ROOT/"tests/sql/photo-like-quota.sql").read_text()
    edu=(INPUTS/"member-education-fixture.sql").read_text()
    # Share the already reviewed real-Auth contact baseline roles, pair predicate,
    # blocks, entitlements and friendship tables. Never create substitute identities.
    parts += [
        "create extension if not exists unaccent with schema extensions; create extension if not exists pg_trgm with schema extensions;",
        between(edu,"create table public.profiles(","create table public.premium_entitlements("),
        "alter table public.profiles enable row level security; grant select on public.profiles,public.premium_entitlements to authenticated;",
        between(edu,"create policy profile_read","create policy friendship_read"),
        "revoke all on function private.visit_pair_allowed(uuid,uuid) from public,anon; grant execute on function private.visit_pair_allowed(uuid,uuid) to authenticated;",
        between(edu,"create function public.relationship_matches","create function public.fixture_id"),
        between(wait,"create table public.events(","create table public.user_blocks("),
        between(wait,"alter table public.events enable","alter table public.user_blocks enable"),
        between(wait,"grant select,update on public.events","insert into public.profiles(id)"),
        between(likes,"create table private.photo_like_log","-- Production-like pair predicate and policy"),
        between(likes,"create policy insert_likes","-- Reproduce the baseline"),
        inner(ROOT/"supabase/drafts/revoke_client_non_dml_grants.sql"),
        inner(ROOT/"db/direct-message-server-timestamps-draft.sql"),
    ]
    require(not any(R["BOUNDARY"].search(p) for p in parts),"Unexpected fixture transaction boundary")
    sql("BEGIN;\n"+"\n".join(parts)+"\nCOMMIT;")
    sql("notify pgrst,'reload schema';")
def snapshot():
    return sql("""select jsonb_build_object(
       'tables',(select jsonb_agg(relname order by relname) from pg_class where relnamespace in ('public'::regnamespace,'private'::regnamespace) and relkind in ('r','p')),
       'functions',(select jsonb_agg(jsonb_build_array(oid::regprocedure::text,pg_get_functiondef(oid),proacl) order by oid::regprocedure::text) from pg_proc where pronamespace in ('public'::regnamespace,'private'::regnamespace) and prokind='f'),
       'triggers',(select jsonb_agg(pg_get_triggerdef(t.oid) order by tgrelid::regclass::text,tgname) from pg_trigger t join pg_class c on c.oid=t.tgrelid where not tgisinternal and c.relnamespace in ('public'::regnamespace,'private'::regnamespace)),
       'rows',jsonb_build_array((select count(*) from public.event_participants),(select count(*) from public.direct_messages),(select count(*) from public.profile_photo_likes),(select count(*) from private.photo_like_log),(select count(*) from private.new_contact_log)))""")
def exercise(cfg):
    anon,admin=cfg["ANON_KEY"],cfg["SERVICE_ROLE_KEY"]
    ids=[];tokens=[]
    for i in range(8):
        creds={"email":"cross67-"+uuid.uuid4().hex+"@example.test","password":secrets.token_urlsafe(27)+"Aa1!"}
        st,u=call("/auth/v1/admin/users",admin,admin,{**creds,"email_confirm":True})
        require(st in (200,201) and u.get("id"),"Synthetic Auth creation")
        uid=str(uuid.UUID(u["id"]))
        st,l=call("/auth/v1/token?grant_type=password",anon,anon,creds)
        require(st==200 and l["user"]["id"]==uid,"Synthetic Auth login")
        ids.append(uid);tokens.append(l["access_token"])
    require(len(set(ids))==len(set(tokens))==8,"Distinct real sessions")
    def rest(actor,path,body=None,method=None,prefer=None):
        return call("/rest/v1"+path,anon,anon if actor is None else tokens[actor],body,method,prefer)
    def like(a,b,retry=False):
        return rest(a,"/profile_photo_likes?on_conflict=user_id,profile_id" if retry else "/profile_photo_likes",{"user_id":ids[a],"profile_id":ids[b]},prefer="resolution=ignore-duplicates,return=representation" if retry else "return=representation")
    def message(a,b):
        return rest(a,"/direct_messages",{"sender_id":ids[a],"recipient_id":ids[b],"body":"Synthetic cross-release message "+str(b)},prefer="return=representation")
    def count(table,a):
        return int(sql("select count(*) from "+table+" where user_id='"+ids[a]+"'"))
    event=str(uuid.uuid4())
    sql("insert into public.profiles(id,display_name,city,bio,interests,avatar_path) values "+",".join("('%s','Synthetic %d','Berlin','',array['Hiking'],'sample.jpg')"%(u,i) for i,u in enumerate(ids)))
    sql("insert into public.premium_entitlements values ('"+ids[1]+"',now()+interval '1 day'); insert into public.events(id,organizer_id,capacity,starts_at) values ('"+event+"','"+ids[0]+"',1,now()+interval '1 day');")
    for _ in range(30):
        if rest(0,"/profile_photo_likes?limit=1")[0]==200:break
        time.sleep(.5)
    else: raise RuntimeError("Baseline schema unavailable")
    require(rest(0,"/event_participants",{"event_id":event,"user_id":ids[0]},prefer="return=representation")[0]==201,"Existing owner attendance")
    require(like(0,2)[0]==201 and like(0,2,True)[0] in (200,201),"Legacy like/retry")
    require(count("private.photo_like_log",0)==2 and message(0,2)[0]==201,"Legacy ledgers populated")
    require(count("private.new_contact_log",0)==1,"Legacy contact quota")
    before=snapshot()
    migrations=inputs()
    body="\n".join(inner(p) for p in migrations)
    # All four candidates in one reversible pre-commit rehearsal.
    sql("BEGIN;\n"+body+"\nROLLBACK;")
    require(snapshot()==before,"Combined rollback did not restore original schema and row counts")
    print("PASS: all four exact candidates coexist in one transaction; complete rollback restores modeled schema, ACL/function/trigger state and existing row counts",flush=True)
    # Actual prospective order, each candidate with its own original transaction.
    for p in migrations:
        sql(p.read_text())
        print("PASS: committed isolated exact candidate "+p.name,flush=True)
    sql("notify pgrst,'reload schema';")
    for _ in range(30):
        st,data=rest(0,"/rpc/my_member_education",{})
        if st==200:break
        time.sleep(.5)
    else:raise RuntimeError("Combined schema not visible")
    require(data["education_level"] is None and not data["discoverable"],"No forced education on existing accounts")
    require(count("private.photo_like_log",0)==2 and count("private.new_contact_log",0)==1,"Existing ledgers retained")
    require(like(0,2,True)[0] in (200,201) and count("private.photo_like_log",0)==2,"Like retry not charged")
    # Same Free member uses all three old/new flows; separate quota counters.
    for t in (3,4,5):require(like(0,t)[0]==201,"Remaining like quota")
    require(like(0,6)[0]==400 and count("private.photo_like_log",0)==5,"Free photo-like cap")
    for t in (3,4,5,6):require(message(0,t)[0]==201,"Independent contact quota")
    require(message(0,7)[0]==400 and count("private.new_contact_log",0)==5,"Free contact cap independent of likes")
    require(count("private.photo_like_log",0)==5,"Contact activity cannot debit like ledger")
    # Free user at both caps can join the queue and be promoted after departure.
    event2=str(uuid.uuid4())
    sql("insert into public.events(id,organizer_id,capacity,starts_at) values ('"+event2+"','"+ids[2]+"',1,now()+interval '1 day');")
    require(rest(2,"/event_participants",{"event_id":event2,"user_id":ids[2]},prefer="return=representation")[0]==201,"Ordinary existing direct attendance")
    def queue(a,action):return rest(a,"/rpc/event_waitlist_action",{"p_event":event2,"p_action":action})
    require(queue(0,"join")[1]["state"]=="waiting","Free member may queue after both quotas")
    require(queue(1,"join")[1]["position"]==2,"Premium joins same queue in FIFO order")
    require(rest(2,"/event_participants?event_id=eq."+event2+"&user_id=eq."+ids[2],method="DELETE")[0] in (200,204),"Owner leaves")
    require(queue(0,"status")[1]["state"]=="joined" and queue(1,"status")[1]["state"]=="waiting","No Premium queue bypass")
    # Same accounts share Premium entitlement and opt-in contracts.
    require(rest(0,"/rpc/set_my_member_education",{"p_level":"bachelor","p_discoverable":True,"p_revision":0})[0]==200,"Free may opt in")
    require(rest(3,"/rpc/set_my_member_education",{"p_level":"bachelor","p_discoverable":False,"p_revision":0})[0]==200,"Private education save")
    def search(a):return rest(a,"/rpc/search_members_by_education",{"p_level":"bachelor"})
    # Parameter name is taken from the exact migrated signature.
    require(search(0)[0]==200 and search(0)[1]==[],"Free education filter unavailable")
    st,rows=search(1); require(st==200 and [x["id"] for x in rows]==[ids[0]],"Premium opt-in filtering and hidden education")
    for t in (0,2,3,4,5,6):require(like(1,t)[0]==201,"Premium likes")
    for t in (0,2,3,4,5,6):require(message(1,t)[0]==201,"Premium contacts")
    require(queue(1,"status")[1]["state"]=="waiting","Premium actions do not alter waitlist position")
    require(rest(0,"/rpc/search_members_advanced",{})[0]==200,"Existing member search remains compatible")
    require(rest(None,"/rpc/my_member_education",{})[0] in (401,403),"Anonymous education unavailable")
    require(sql("select count(*) from private.event_waitlist_promotions where event_id='"+event2+"'")== "1","Exactly one promotion")
    print("PASS: same real Auth accounts preserve independent Free quotas, Premium entitlement, FIFO promotion, optional education and old discovery/attendance paths",flush=True)
def main():
    require(os.getenv("GITHUB_ACTIONS")=="true" and os.getenv("RUNNER_ENVIRONMENT")=="github-hosted","Disposable GitHub-hosted runner only")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="beta67-cross-") as work:
        def cli(*args):
            return subprocess.run(["supabase",*args],cwd=work,capture_output=True,text=True,env={k:os.environ[k] for k in ("PATH","HOME","CI") if k in os.environ})
        checked(cli("init"),"Local initialization")
        try:
            checked(cli("start","-x","studio,postgres-meta,edge-runtime,realtime,logflare,vector,supavisor"),"Local startup")
            cfg=local_config(checked(cli("status","-o","json"),"Local status").stdout)
            baseline()
            exercise(cfg)
        finally:
            checked(cli("stop","--no-backup"),"Discard disposable stack")
            print("PASS: disposable stack discarded without backup",flush=True)
if __name__=="__main__":main()
