"""Actual group photo browser journey with disposable local Auth, PostgREST and Storage only."""
import json, os, runpy, secrets, subprocess, tempfile, uuid
from pathlib import Path
HERE=Path(__file__).resolve().parent;ROOT=HERE.parent.parent
H=runpy.run_path(str(HERE/"beta-web-journey-local.py"))
require,checked,local_config,call,sql=(H[x] for x in ("require","checked","local_config","call","sql"))
def install():
    H["install"]()
    sql((HERE/"beta-group-journey-fixture.sql").read_text())
    sql((HERE/"community-photo-storage-fixture.sql").read_text())
    sql((ROOT/"supabase/drafts/community_photo_owner_path.sql").read_text())
    sql("notify pgrst, 'reload schema';")
def exercise(cfg):
    anon,admin=cfg["ANON_KEY"],cfg["SERVICE_ROLE_KEY"]
    identities=[]
    for i in range(3):
        creds={"email":"group-journey-"+uuid.uuid4().hex+"@example.test","password":secrets.token_urlsafe(27)+"Aa1!"}
        status,user=call("/auth/v1/admin/users",admin,admin,{**creds,"email_confirm":True})
        require(status in (200,201) and user.get("id"),"Disposable user creation failed")
        identities.append({**creds,"id":str(uuid.UUID(user["id"]))})
    ids=[u["id"] for u in identities]
    require(len(set(ids))==3,"Separate user accounts needed")
    sql("insert into public.profiles(id,display_name,interests) values "+",".join("('%s','Fixture alias %s',array['Hiking'])"%(u,i) for i,u in enumerate(ids))+";")
    env={k:os.environ[k] for k in ("PATH","HOME","CI") if k in os.environ}
    env.update({"BETA_LOCAL_KEY":anon,"BETA_LOCAL_IDENTITIES":json.dumps(identities)})
    result=subprocess.run(["node","tests/community-photo-browser.cjs"],cwd=ROOT,env=env,capture_output=True,text=True,timeout=140)
    labels=[x for x in (result.stdout+"\n"+result.stderr).splitlines() if x.startswith(("PASS:","FAIL_STAGE:")) and H["re_safe"](x)]
    require(result.returncode==0,"Group browser journey failed: "+"; ".join(labels[-10:]))
    for line in labels:print(line,flush=True)
    require(sql("select count(*) from public.community_groups where name='Isolated group journey' and owner_id='"+ids[0]+"'")=="1","Expected one actual created group")
    require(sql("select count(*) from public.community_members")=="0","Membership departure not persisted")
    require(sql("select count(*) from public.community_posts p join public.community_groups g on g.id=p.group_id where g.name='Isolated group journey' and ((p.author_id='"+ids[0]+"' and p.body='Synthetic owner group message') or (p.author_id='"+ids[1]+"' and p.body='Synthetic member group message'))")=="2","Expected actual persisted group posts")
    require(sql("select count(*) from public.community_posts")=="2","Unexpected duplicate group post")
    require(sql("select count(*) from public.community_posts p join storage.objects o on o.bucket_id='community-photos' and o.name=p.photo_path")== "2","Expected two published private objects")
    require(sql("select count(*) from storage.objects where bucket_id='community-photos'")== "2","Unexpected extra uploaded object")
    print("PASS: exactly two private photo objects and posts persisted, membership removed",flush=True)
def main():
    require(os.getenv("GITHUB_ACTIONS")=="true" and os.getenv("RUNNER_ENVIRONMENT")=="github-hosted","Disposable GitHub-hosted runner required")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="community-photo-browser-") as work:
        def cli(*args):
            return subprocess.run(["supabase",*args],cwd=work,capture_output=True,text=True,timeout=600,env={k:os.environ[k] for k in ("PATH","HOME","CI") if k in os.environ})
        checked(cli("init"),"Local initialization failed")
        try:
            checked(cli("start","-x","studio,postgres-meta,edge-runtime,realtime,logflare,vector,supavisor"),"Local startup failed")
            cfg=local_config(checked(cli("status","-o","json"),"Local status failed").stdout)
            install();exercise(cfg)
        finally:
            checked(cli("stop","--no-backup"),"Could not discard local stack")
            print("PASS: disposable group journey stack and test users discarded",flush=True)
if __name__=="__main__":main()
