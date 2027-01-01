"""Real signed-in PostgREST acceptance of the waitlist draft.
Only a fresh disposable local Supabase stack on GitHub-hosted CI; never hosted.
"""
import json, os, runpy, secrets, subprocess, tempfile, time, uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
HERE=Path(__file__).resolve().parent
ROOT=HERE.parent.parent
H=runpy.run_path(str(HERE/"unified-contact-local-auth.py"))
require,checked,local_config,call,sql=(H[x] for x in ("require","checked_cli_result","local_config","call","sql"))
def install():
    verify="""do $$begin if current_database()<>'postgres' or current_user<>'postgres'
      or to_regnamespace('private') is not null or exists(select from auth.users)
      or exists(select from pg_class where relnamespace='public'::regnamespace and relkind in ('r','p'))
      then raise exception 'Fresh disposable Supabase required';end if;end$$;
      create schema private;
      alter default privileges in schema public revoke all on tables from anon,authenticated;
      alter default privileges in schema public revoke execute on functions from anon,authenticated;
      grant usage on schema private to authenticated;"""
    fixture=(HERE/"event-waitlist-fixture.sql").read_text()
    start=fixture.index("create table public.profiles(")
    end=fixture.index("insert into public.profiles(id)",start)
    # Keep real Supabase roles and auth.uid; use only the isolated app table
    # shape, RLS/grants and capacity triggers from the verified SQL fixture.
    sql(verify+"\n"+fixture[start:end])
    sql((ROOT/"supabase/drafts/event_waitlist.sql").read_text())
    sql("notify pgrst, 'reload schema';")
def exercise(cfg):
    anon,admin=cfg["ANON_KEY"],cfg["SERVICE_ROLE_KEY"]
    ids=[];tokens=[]
    for i in range(5):
        creds={"email":"member-"+uuid.uuid4().hex+"@example.test","password":secrets.token_urlsafe(27)+"Aa1!"}
        status,user=call("/auth/v1/admin/users",admin,admin,{**creds,"email_confirm":True})
        require(status in (200,201) and user.get("id"),"Disposable user creation failed")
        uid=str(uuid.UUID(user["id"]))
        status,login=call("/auth/v1/token?grant_type=password",anon,anon,creds)
        require(status==200 and login["user"]["id"]==uid,"Disposable Auth login failed")
        ids.append(uid);tokens.append(login["access_token"])
    require(len(set(ids))==5 and len(set(tokens))==5,"Distinct real Auth sessions required")
    print("PASS: five distinct signed-in local Auth identities",flush=True)
    events=[str(uuid.uuid4()) for _ in range(3)]
    sql("insert into public.profiles(id) values "+",".join("('%s')"%i for i in ids)+";\n"+
        "insert into public.events(id,organizer_id,capacity,starts_at) values "+
        ",".join("('%s','%s',1,now()+interval '1 day')"%(e,ids[0]) for e in events)+";")
    def rest(actor,path,body=None,method=None,prefer=None):
        require(path.startswith("/") and not path.startswith("//"),"Invalid local REST path")
        return call("/rest/v1"+path,anon,anon if actor is None else tokens[actor],body,method,prefer)
    def rpc(actor,event,action):
        status,row=rest(actor,"/rpc/event_waitlist_action",{"p_event":event,"p_action":action})
        require(status==200 and isinstance(row,dict) and row.get("event_id")==event and row.get("user_id")==ids[actor],"Wrong own RPC receipt")
        return row
    def join(actor,event):
        return rest(actor,"/event_participants",{"event_id":event,"user_id":ids[actor]},prefer="return=minimal")
    def depart(actor,event,user):
        return rest(actor,"/event_participants?event_id=eq."+event+"&user_id=eq."+user,method="DELETE",prefer="return=minimal")
    e,blocked,vacant=events
    for _ in range(30):
        status,_=rest(0,"/events?select=id&limit=1")
        if status==200:break
        time.sleep(0.5)
    else:raise RuntimeError("Local PostgREST schema unavailable")
    require(join(0,e)[0] in (200,201,204),"Owner attendance failed")
    require(rpc(1,e,"join")["position"]==1,"First queue position wrong")
    require(rpc(1,e,"join")["position"]==1,"Duplicate queue attempt changed position")
    require(rpc(2,e,"join")["position"]==2,"Second queue position wrong")
    own=rpc(3,e,"status");require(own["state"]=="full" and own["position"] is None,"Unqueued member received foreign queue data")
    require(rest(None,"/rpc/event_waitlist_action",{"p_event":e,"p_action":"status"})[0]>=400,"Anonymous waitlist RPC succeeded")
    require(rest(3,"/event_waitlist?select=*")[0]>=400,"Private queue exposed via API")
    require(rest(3,"/rpc/event_waitlist_action",{"p_event":e,"p_action":"status","p_user":ids[1]})[0]>=400,"RPC accepted foreign identity")
    # Independent real HTTP clients compete against the seat opened by A.
    with ThreadPoolExecutor(max_workers=3) as pool:
        a=pool.submit(depart,0,e,ids[0]);c=pool.submit(rpc,2,e,"join");d=pool.submit(join,3,e)
        require(a.result()[0] in (200,204),"Departure failed")
        require(c.result()["state"]=="waiting","Queued retry bypassed FIFO")
        require(d.result()[0]>=400,"Stale direct join bypassed FIFO")
    require(rpc(1,e,"status")["state"]=="joined","First member not promoted")
    require(rpc(2,e,"status")["position"]==1,"Second member incorrect position")
    require(sql("select count(*) from private.event_waitlist_promotions where event_id='"+e+"'")=="1","Duplicate promotion intent")
    require(depart(1,e,ids[1])[0] in (200,204),"Promoted member departure failed")
    require(rpc(2,e,"status")["state"]=="joined","Second member not promoted")
    require(sql("select count(*) from private.event_waitlist_promotions where event_id='"+e+"'")=="2","Missing or duplicate second promotion intent")
    print("PASS: real HTTP RPC FIFO, duplicate/retry, simultaneous departure/direct join, own-only receipts and exact promotion count",flush=True)
    require(join(0,blocked)[0] in (200,201,204),"Blocked-case owner attendance")
    require(rpc(3,blocked,"join")["position"]==1 and rpc(4,blocked,"join")["position"]==2,"Blocked-case initial queue")
    sql("insert into public.user_blocks values('"+ids[0]+"','"+ids[3]+"')")
    require(depart(0,blocked,ids[0])[0] in (200,204),"Blocked-case departure")
    require(rpc(3,blocked,"status")["state"]=="unavailable","Blocked user received state")
    require(rpc(4,blocked,"status")["state"]=="joined","Eligible successor not promoted")
    require(join(1,vacant)[0] in (200,201,204),"Vacant direct join regressed")
    require(sql("select not exists(select 1 from public.events e where capacity<(select count(*) from public.event_participants p where p.event_id=e.id)) and not exists(select 1 from private.event_waitlist_promoting)")=="t","Capacity/guard invariant failed")
    print("PASS: blocked eligibility, normal vacant join, capacity and internal guard invariant",flush=True)
def main():
    require(os.getenv("GITHUB_ACTIONS")=="true" and os.getenv("RUNNER_ENVIRONMENT")=="github-hosted","Disposable GitHub-hosted runner required")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="beta-waitlist-http-") as work:
        def cli(*args):
            return subprocess.run(["supabase",*args],cwd=work,capture_output=True,text=True,timeout=600,env={k:os.environ[k] for k in ("PATH","HOME","CI") if k in os.environ})
        checked(cli("init"),"Local initialization failed")
        try:
            checked(cli("start","-x","studio,postgres-meta,edge-runtime,realtime,logflare,vector,supavisor"),"Local startup failed")
            cfg=local_config(checked(cli("status","-o","json"),"Local status failed").stdout)
            install();exercise(cfg)
        finally:
            checked(cli("stop","--no-backup"),"Could not discard local stack")
            print("PASS: disposable Auth/database and all test identities discarded",flush=True)
if __name__=="__main__":main()
