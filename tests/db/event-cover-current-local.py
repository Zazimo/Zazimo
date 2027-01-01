"""Current full web + real private cover persistence through unchanged #52 gateway factories.
Disposable GitHub-hosted Auth, PostgREST, Storage only; no linked project.
"""
import json, os, re, runpy, secrets, subprocess, tempfile, time, uuid
from pathlib import Path
HERE=Path(__file__).resolve().parent
ROOT=HERE.parent.parent
H=runpy.run_path(str(HERE/"unified-contact-local-auth.py"))
require,checked,local_config,call,sql=(H[x] for x in ("require","checked_cli_result","local_config","call","sql"))
MIGRATIONS=("20270101100000_event_cover_photos.sql","20270101100001_event_cover_upload_gateway.sql","20270101100002_event_cover_read_gateway.sql")

def install():
    sql("""do $$begin if current_database()<>'postgres' or current_user<>'postgres'
      or to_regnamespace('private') is not null or exists(select from auth.users)
      or exists(select from pg_class where relnamespace='public'::regnamespace and relkind in ('r','p'))
      or exists(select from storage.buckets where id='event-cover-photos')
      then raise exception 'Fresh disposable Supabase required';end if;end$$;
      create schema private;
      alter default privileges in schema public revoke all on tables from anon,authenticated;
      alter default privileges in schema public revoke execute on functions from anon,authenticated;
      grant usage on schema private to authenticated;""")
    fixture=(HERE/"event-waitlist-fixture.sql").read_text()
    sql(fixture[fixture.index("create table public.profiles("):fixture.index("insert into public.profiles(id)")])
    sql((HERE/"beta-web-journey-fixture.sql").read_text())
    for name in MIGRATIONS:sql((ROOT/"supabase/release-candidates"/name).read_text())
    require(sql("select not public and file_size_limit=5242880 and allowed_mime_types=array['image/jpeg'] from storage.buckets where id='event-cover-photos'")=="t","Private cover bucket mismatch")
    sql("notify pgrst, 'reload schema';")

def exercise(cfg):
    anon,admin=cfg["ANON_KEY"],cfg["SERVICE_ROLE_KEY"]
    identities=[]
    for i,name in enumerate(("Cover owner","Cover viewer")):
        creds={"email":"cover-"+uuid.uuid4().hex+"@example.test","password":secrets.token_urlsafe(27)+"Aa1!"}
        status,user=call("/auth/v1/admin/users",admin,admin,{**creds,"email_confirm":True})
        require(status in (200,201) and user.get("id"),"Disposable account creation failed")
        uid=str(uuid.UUID(user["id"]))
        identities.append({**creds,"id":uid,"name":name})
    ids=[u["id"] for u in identities]
    require(len(set(ids))==2,"Distinct real Auth accounts required")
    event,group_event,group=(str(uuid.uuid4()) for _ in range(3))
    sql("insert into public.profiles(id,display_name,interests) values "+
        ",".join("('%s','%s',array['Hiking'])"%(u["id"],u["name"]) for u in identities)+";"+
        "insert into public.events(id,organizer_id,title,location,category,capacity,starts_at,group_id) values "+
        f"('{event}','{ids[0]}','Disposable private cover','Fixture','Treffen',10,now()+interval '1 day',null),"+
        f"('{group_event}','{ids[0]}','Disposable group event','Fixture','Treffen',10,now()+interval '2 days','{group}');")
    env={k:os.environ[k] for k in ("PATH","HOME","CI") if k in os.environ}
    env.update({"COVER_LOCAL_KEY":anon,"COVER_LOCAL_ADMIN":admin,"COVER_LOCAL_IDENTITIES":json.dumps(identities),
        "COVER_EVENT_ID":event,"COVER_GROUP_EVENT_ID":group_event})
    result=subprocess.run(["node","tests/event-cover-current-browser.cjs"],cwd=ROOT,env=env,capture_output=True,text=True,timeout=180)
    labels=[x for x in (result.stdout+"\n"+result.stderr).splitlines()
        if x.startswith(("PASS:","FAIL_STAGE:")) and re.fullmatch(r"[A-Za-z0-9 :,_/.-]{1,180}",x)]
    if result.returncode:raise RuntimeError("Current web cover acceptance failed: "+"; ".join(labels[-10:]))
    for line in labels:print(line,flush=True)
    require(sql(f"select count(*) from public.event_cover_photos where event_id='{event}'")=="0","Removal metadata not persisted")
    require(sql("select count(*) from storage.objects where bucket_id='event-cover-photos'")=="0","Retired cover bytes not cleaned up")
    require(sql("select count(*) from private.event_cover_path_state where state='retired'")=="2","Expected two retired immutable paths")
    require(sql("select count(*) from public.events")=="2","Activity records changed unexpectedly")
    print("PASS: actual metadata removed, two retired paths, zero cover objects, both activities preserved",flush=True)

def main():
    require(os.getenv("GITHUB_ACTIONS")=="true" and os.getenv("RUNNER_ENVIRONMENT")=="github-hosted","Disposable GitHub-hosted runner required")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="cover-current-browser-") as work:
        def cli(*args):
            return subprocess.run(["supabase",*args],cwd=work,capture_output=True,text=True,timeout=600,env={k:os.environ[k] for k in ("PATH","HOME","CI") if k in os.environ})
        checked(cli("init"),"Local initialization failed")
        try:
            checked(cli("start","-x","studio,postgres-meta,edge-runtime,realtime,logflare,vector,supavisor"),"Local startup failed")
            cfg=local_config(checked(cli("status","-o","json"),"Local status failed").stdout)
            install();exercise(cfg)
        finally:
            checked(cli("stop","--no-backup"),"Could not discard local stack")
            print("PASS: disposable Auth, Storage, database and all fixtures discarded",flush=True)
if __name__=="__main__":main()
