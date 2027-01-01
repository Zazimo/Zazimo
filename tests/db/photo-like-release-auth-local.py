"""Real local Auth acceptance of the exact photo-like quota release candidate.
Never connect to a hosted project or touch production data.
"""
import os,runpy,secrets,subprocess,tempfile,time,uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
HERE=Path(__file__).resolve().parent
ROOT=HERE.parent.parent
H=runpy.run_path(str(HERE/"unified-contact-local-auth.py"))
require,checked,local_config,call,sql=(H[x] for x in ("require","checked_cli_result","local_config","call","sql"))
def fixture():
    pre="""do $$begin if current_database()<>'postgres' or current_user<>'postgres'
      or to_regnamespace('private') is not null or exists(select from auth.users)
      or exists(select from pg_class where relnamespace='public'::regnamespace and relkind in ('r','p'))
      then raise exception 'Fresh disposable Supabase required';end if;end$$;
      create schema private;
      alter default privileges in schema public revoke all on tables from anon,authenticated;
      alter default privileges in schema public revoke execute on functions from anon,authenticated;"""
    text=(ROOT/"tests/sql/photo-like-quota.sql").read_text()
    start=text.index("create table public.profiles(")
    end=text.index("-- Reproduce the baseline",start)
    shape=text[start:end]
    shape="\n".join(line for line in shape.splitlines() if not line.startswith("insert into public.profiles select fixture_id"))
    sql(pre+"\n"+shape)
    sql("notify pgrst, 'reload schema';")
def exercise(cfg):
    anon,admin=cfg["ANON_KEY"],cfg["SERVICE_ROLE_KEY"]
    ids=[];tokens=[]
    for i in range(8):
        creds={"email":"like-"+uuid.uuid4().hex+"@example.test","password":secrets.token_urlsafe(27)+"Aa1!"}
        status,user=call("/auth/v1/admin/users",admin,admin,{**creds,"email_confirm":True})
        require(status in (200,201) and user.get("id"),"Disposable Auth creation failed")
        uid=str(uuid.UUID(user["id"]))
        status,login=call("/auth/v1/token?grant_type=password",anon,anon,creds)
        require(status==200 and login["user"]["id"]==uid,"Disposable real Auth login failed")
        ids.append(uid);tokens.append(login["access_token"])
    require(len(set(ids))==8 and len(set(tokens))==8,"Distinct real local Auth sessions")
    sql("insert into public.profiles(id,avatar_path) values "+",".join("('%s',%s)"%(uid,"null" if i==7 else "'synthetic.jpg'") for i,uid in enumerate(ids)))
    def rest(actor,path,body=None,method=None,prefer=None):
        require(path.startswith("/") and not path.startswith("//"),"Only local REST path allowed")
        return call("/rest/v1"+path,anon,anon if actor is None else tokens[actor],body,method,prefer)
    path="/profile_photo_likes?on_conflict=user_id,profile_id"
    def like(actor,target,retry=False):
        return rest(actor,path if retry else "/profile_photo_likes",{"user_id":ids[actor],"profile_id":ids[target]},prefer="resolution=ignore-duplicates,return=representation" if retry else "return=representation")
    def count(actor):
        return int(sql("select count(*) from private.photo_like_log where user_id='"+ids[actor]+"'"))
    def rows(actor):
        return int(sql("select count(*) from public.profile_photo_likes where user_id='"+ids[actor]+"'"))
    def quota(result):
        return result[0]==400 and isinstance(result[1],dict) and result[1].get("message")=="Free: daily photo like limit reached"
    for _ in range(30):
        if rest(0,"/profile_photo_likes?limit=1")[0]==200:break
        time.sleep(0.5)
    else:raise RuntimeError("Local PostgREST schema unavailable")
    require(like(0,1)[0]==201,"Existing ordinary like")
    status,data=like(0,1,True)
    require(status in (200,201) and data==[] and count(0)==2 and rows(0)==1,"Legacy duplicate charge reproduced only in synthetic stack")
    sql((ROOT/"supabase/drafts/photo_like_quota_after_insert.sql").read_text())
    sql("notify pgrst, 'reload schema';")
    require(sql("select tgtype=5 from pg_trigger where tgrelid='public.profile_photo_likes'::regclass and tgname='photo_like_quota'")=="t","Exact migration changes timing")
    status,data=like(0,1,True)
    require(status in (200,201) and data==[] and count(0)==2 and rows(0)==1,"Existing ledger retained; retry no longer charges")
    for t in (2,3,4): require(like(0,t)[0]==201,"Existing account remaining slots")
    require(quota(like(0,5)) and count(0)==5 and rows(0)==4,"Old ledger preserved and quota authoritative")
    print("PASS: real Auth baseline and migration preserve existing rows/ledger, no-op no longer charges",flush=True)
    for t in (0,2,3,4,5): require(like(1,t)[0]==201,"Fresh Free like")
    require(quota(like(1,6)),"Sixth Free like rejected")
    require(like(1,0,True)[1]==[] and count(1)==5 and rows(1)==5,"Duplicate retry at cap not charged")
    pair="/profile_photo_likes?user_id=eq."+ids[1]+"&profile_id=eq."+ids[0]
    require(rest(0,pair,method="DELETE",prefer="return=representation")== (200,[]),"Foreign unlike denied")
    require(rest(1,pair,method="DELETE",prefer="return=representation")[0]==200,"Own unlike")
    require(quota(like(1,0)) and count(1)==5 and rows(1)==4,"Unlike cannot refund usage")
    sql("update private.photo_like_log set created_at=now()-interval '25 hours' where ctid=(select ctid from private.photo_like_log where user_id='"+ids[1]+"' limit 1)")
    require(like(1,0)[0]==201 and count(1)==6 and rows(1)==5,"Rolling slot reusable")
    sql("insert into public.premium_entitlements values('"+ids[2]+"',now()+interval '1 hour')")
    for t in (0,1,3,4,5,6): require(like(2,t)[0]==201,"Premium actual like")
    require(count(2)==6 and rows(2)==6,"Premium actual usage recorded")
    for t in (0,1,2,4): require(like(3,t)[0]==201,"Prepare last slot")
    with ThreadPoolExecutor(max_workers=2) as pool:
        attempts=list(pool.map(lambda _:like(3,5,True),range(2)))
    require(all(s in (200,201) and isinstance(v,list) for s,v in attempts) and sorted(len(v) for _,v in attempts)==[0,1],"Concurrent same-target retry")
    require(count(3)==5 and rows(3)==5 and quota(like(3,6)),"One remaining slot charged exactly once")
    require(rest(None,"/profile_photo_likes",{"user_id":ids[4],"profile_id":ids[0]})[0]>=400,"Anonymous mutation denied")
    require(rest(4,"/profile_photo_likes",{"user_id":ids[5],"profile_id":ids[0]})[0]>=400,"Wrong identity denied")
    require(like(4,7)[0]>=400,"Missing photo denied")
    sql("insert into public.user_blocks values('"+ids[0]+"','"+ids[4]+"')")
    require(like(4,0)[0]>=400 and count(4)==0 and rows(4)==0,"Blocked like and denied requests leave no usage")
    print("PASS: real accounts, five/six boundary, retry, unlike, rolling expiry, Premium, concurrent last-slot and denied access",flush=True)
def main():
    require(os.getenv("GITHUB_ACTIONS")=="true" and os.getenv("RUNNER_ENVIRONMENT")=="github-hosted","Disposable GitHub-hosted CI only")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="photo-like-auth-") as work:
        def cli(*args):
            return subprocess.run(["supabase",*args],cwd=work,capture_output=True,text=True,timeout=600,env={k:os.environ[k] for k in ("PATH","HOME","CI") if k in os.environ})
        checked(cli("init"),"Local initialization failed")
        try:
            checked(cli("start","-x","studio,postgres-meta,edge-runtime,realtime,logflare,vector,supavisor"),"Local startup failed")
            cfg=local_config(checked(cli("status","-o","json"),"Local status failed").stdout)
            fixture();exercise(cfg)
        finally:
            checked(cli("stop","--no-backup"),"Could not discard local stack")
            print("PASS: disposable Auth/database and all eight test identities discarded",flush=True)
if __name__=="__main__":main()
