"""Run actual application browsers with real local Auth/PostgREST, no production.
Ancillary unrelated endpoints are neutral synthetic responses; activity,
attendance, waitlist, profile and chat core paths use the real local API.
"""
import json, os, runpy, secrets, subprocess, tempfile, time, uuid
from pathlib import Path
HERE=Path(__file__).resolve().parent;ROOT=HERE.parent.parent
H=runpy.run_path(str(HERE/"unified-contact-local-auth.py"))
require,checked,local_config,call,sql=(H[x] for x in ("require","checked_cli_result","local_config","call","sql"))
def install():
    sql("""do $$begin if current_database()<>'postgres' or current_user<>'postgres'
      or to_regnamespace('private') is not null or exists(select from auth.users)
      or exists(select from pg_class where relnamespace='public'::regnamespace and relkind in ('r','p'))
      then raise exception 'Fresh disposable Supabase required';end if;end$$;
      create schema private;
      alter default privileges in schema public revoke all on tables from anon,authenticated;
      alter default privileges in schema public revoke execute on functions from anon,authenticated;
      grant usage on schema private to authenticated;""")
    fixture=(HERE/"event-waitlist-fixture.sql").read_text()
    sql(fixture[fixture.index("create table public.profiles("):fixture.index("insert into public.profiles(id)")])
    sql((ROOT/"supabase/drafts/event_waitlist.sql").read_text())
    sql((HERE/"beta-web-journey-fixture.sql").read_text())
    sql("notify pgrst, 'reload schema';")
def exercise(cfg):
    anon,admin=cfg["ANON_KEY"],cfg["SERVICE_ROLE_KEY"]
    identities=[]
    for i in range(3):
        creds={"email":"journey-"+uuid.uuid4().hex+"@example.test","password":secrets.token_urlsafe(27)+"Aa1!"}
        status,user=call("/auth/v1/admin/users",admin,admin,{**creds,"email_confirm":True})
        require(status in (200,201) and user.get("id"),"Disposable user creation failed")
        uid=str(uuid.UUID(user["id"]))
        identities.append({**creds,"id":uid})
    ids=[u["id"] for u in identities]
    require(len(set(ids))==3,"Separate user accounts needed")
    sql("insert into public.profiles(id,display_name,interests) values "+",".join("('%s','Fixture alias %s',array['Hiking'])"%(u,i) for i,u in enumerate(ids))+";")
    title="Isolated beta journey"
    env={k:os.environ[k] for k in ("PATH","HOME","CI") if k in os.environ}
    env.update({"BETA_LOCAL_KEY":anon,"BETA_LOCAL_IDENTITIES":json.dumps(identities),"BETA_FIXTURE_TITLE":title})
    result=subprocess.run(["node","tests/beta-web-journey-browser.cjs"],cwd=ROOT,env=env,capture_output=True,text=True,timeout=120)
    # Browser error may contain request context; keep secrets out of logs.
    if result.returncode:
        # only allow known stage labels; never raw browser output or credentials
        labels=[x for x in (result.stdout+"\n"+result.stderr).splitlines() if x.startswith(("PASS:","FAIL_STAGE:")) and re_safe(x)]
        raise RuntimeError("Browser journey failed: "+"; ".join(labels[-10:]))
    for line in result.stdout.splitlines():
        if line.startswith("PASS:") and re_safe(line):print(line,flush=True)
    require(sql("select count(*) from public.events where title='Isolated beta journey' and organizer_id='"+ids[0]+"'")=="1","Expected one actual created event")
    require(sql("select count(*) from public.event_participants p join public.events e on e.id=p.event_id where e.title='Isolated beta journey' and p.user_id='"+ids[1]+"'")=="1","Promoted attendee not recorded")
    require(sql("select count(*) from private.event_waitlist_promotions p join public.events e on e.id=p.event_id where e.title='Isolated beta journey' and p.user_id='"+ids[1]+"'")=="1","Incorrect actual promotion receipt")
    require(sql("select count(*) from public.event_chat_messages m join public.events e on e.id=m.event_id where e.title='Isolated beta journey' and m.author_id='"+ids[1]+"' and m.body='Synthetic beta message'")=="1","Actual chat write missing")
    print("PASS: actual persisted event, promoted member, one promotion intent and one message",flush=True)
def re_safe(line):
    return len(line)<200 and all(c.isascii() and (c.isalnum() or c in " :,-_/") for c in line)
def main():
    require(os.getenv("GITHUB_ACTIONS")=="true" and os.getenv("RUNNER_ENVIRONMENT")=="github-hosted","Disposable GitHub-hosted runner required")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="beta-web-journey-") as work:
        def cli(*args):
            return subprocess.run(["supabase",*args],cwd=work,capture_output=True,text=True,timeout=600,env={k:os.environ[k] for k in ("PATH","HOME","CI") if k in os.environ})
        checked(cli("init"),"Local initialization failed")
        try:
            checked(cli("start","-x","studio,postgres-meta,edge-runtime,realtime,logflare,vector,supavisor"),"Local startup failed")
            cfg=local_config(checked(cli("status","-o","json"),"Local status failed").stdout)
            install();exercise(cfg)
        finally:
            checked(cli("stop","--no-backup"),"Could not discard local stack")
            print("PASS: disposable web journey stack and test users discarded",flush=True)
if __name__=="__main__":main()
