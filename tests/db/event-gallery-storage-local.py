"""Real private attachment gallery acceptance on disposable GitHub-hosted Supabase.
No configured remote endpoint, hosted credentials, actual members or objects.
"""
import base64, http.client, json, os, re, runpy, secrets, subprocess, tempfile, time, uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import quote

HERE=Path(__file__).resolve().parent
ROOT=HERE.parent.parent
H=runpy.run_path(str(HERE/"unified-contact-local-auth.py"))
require,checked,local_config,call,sql=(H[x] for x in ("require","checked_cli_result","local_config","call","sql"))

PNG=[
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNg+M8AAAICAQB7CYF4AAAAAElFTkSuQmCC"
]
TITLE="Disposable private attachment gallery"

def install():
    sql("""do $$begin if current_database()<>'postgres' or current_user<>'postgres'
      or to_regnamespace('private') is not null or exists(select from auth.users)
      or exists(select from pg_class where relnamespace='public'::regnamespace and relkind in ('r','p'))
      or exists(select from storage.buckets where id='event-attachments')
      then raise exception 'Fresh disposable Supabase required';end if;end$$;
      create schema private;
      alter default privileges in schema public revoke all on tables from anon,authenticated;
      alter default privileges in schema public revoke execute on functions from anon,authenticated;
      grant usage on schema private to authenticated;""")
    fixture=(HERE/"event-waitlist-fixture.sql").read_text()
    sql(fixture[fixture.index("create table public.profiles("):fixture.index("insert into public.profiles(id)")])
    sql((HERE/"beta-web-journey-fixture.sql").read_text())
    sql((HERE/"event-gallery-storage-fixture.sql").read_text())
    require(sql("select not public and file_size_limit=26214400 from storage.buckets where id='event-attachments'")=="t","Private bucket fixture missing")
    sql("notify pgrst, 'reload schema';")

def storage_upload(key,token,path,content,mime):
    # Explicit loopback host, no redirects and no proxy variables.
    require(re.fullmatch(r"[a-f0-9-]{36}/[a-f0-9-]{36}/[a-zA-Z0-9._-]+",path) is not None,"Invalid synthetic attachment path")
    url="/storage/v1/object/event-attachments/"+"/".join(quote(x,safe="") for x in path.split("/"))
    conn=http.client.HTTPConnection("127.0.0.1",54321,timeout=20)
    try:
        conn.request("POST",url,content,{"apikey":key,"Authorization":"Bearer "+token,
            "Content-Type":mime,"x-upsert":"false"})
        res=conn.getresponse();res.read()
        require(res.status in (200,201),"Signed-in fixture upload failed: HTTP "+str(res.status))
    finally:conn.close()

def fixture_uploads(event,ids):
    # Owner page 1 contains 100 ordinary non-photo files, not mocked empty pages.
    # Their names sort before two late photos. A second member has 26 photos
    # (more than one 24-tile gallery page). Duplicate display names span folders.
    objects=[]
    for i in range(100):
        name=f"00000000-0000-4000-8000-{i+1:012d}-document.pdf"
        objects.append((0,f"{event}/{ids[0]}/{name}",b"%PDF-1.1\n%%EOF\n","application/pdf",None))
    for i in range(26):
        display="Group-photo.png" if i==0 else f"Other-photo-{i:02d}.png"
        name=f"10000000-0000-4000-8000-{i+1:012d}-{display}"
        encoded=PNG[i%2]
        objects.append((2,f"{event}/{ids[2]}/{name}",base64.b64decode(encoded),"image/png",
                        {"name":display,"bytes":encoded,"uploader":2}))
    for i,display in enumerate(("Group-photo.png","Late-original.png")):
        name=f"f0000000-0000-4000-8000-{i+1:012d}-{display}"
        encoded=PNG[1-i]
        objects.append((0,f"{event}/{ids[0]}/{name}",base64.b64decode(encoded),"image/png",
                        {"name":display,"bytes":encoded,"uploader":0}))
    return objects

def exercise(cfg):
    anon,admin=cfg["ANON_KEY"],cfg["SERVICE_ROLE_KEY"]
    names=["Gallery owner","Gallery mobile","Gallery desktop","Gallery outsider"]
    identities=[];tokens=[]
    for i in range(4):
        creds={"email":"gallery-"+uuid.uuid4().hex+"@example.test","password":secrets.token_urlsafe(27)+"Aa1!"}
        status,user=call("/auth/v1/admin/users",admin,admin,{**creds,"email_confirm":True})
        require(status in (200,201) and user.get("id"),"Disposable user creation failed")
        uid=str(uuid.UUID(user["id"]))
        status,login=call("/auth/v1/token?grant_type=password",anon,anon,creds)
        require(status==200 and login["user"]["id"]==uid,"Disposable auth login failed")
        identities.append({**creds,"id":uid,"name":names[i]});tokens.append(login["access_token"])
    ids=[u["id"] for u in identities]
    require(len(set(ids))==4 and len(set(tokens))==4,"Separate real Auth sessions required")
    event=str(uuid.uuid4())
    sql("insert into public.profiles(id,display_name,interests) values "+
        ",".join("('%s','%s',array['Hiking'])"%(u,names[i]) for i,u in enumerate(ids))+";"+
        "insert into public.events(id,organizer_id,title,location,category,capacity,starts_at) values "+
        f"('{event}','{ids[0]}','{TITLE}','Fixture trail','Treffen',10,now()+interval '1 day');")
    for _ in range(30):
        if call("/rest/v1/events?select=id&limit=1",anon,tokens[0])[0]==200:break
        time.sleep(0.5)
    else:raise RuntimeError("Local PostgREST schema unavailable")
    for i in (1,2):
        require(call("/rest/v1/event_participants",anon,tokens[i],{"event_id":event,"user_id":ids[i]},prefer="return=minimal")[0] in (200,201,204),"Real attendee fixture enrollment failed")
    objects=fixture_uploads(event,ids)
    def upload(obj):
        actor,path,body,mime,_=obj
        storage_upload(anon,tokens[actor],path,body,mime)
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(upload,objects))
    require(sql("select count(*) from storage.objects where bucket_id='event-attachments'")=="128","Exact private object count wrong")
    print("PASS: four local Auth identities, two real uploaders, 128 actual private Storage objects",flush=True)
    env={k:os.environ[k] for k in ("PATH","HOME","CI") if k in os.environ}
    env.update({"GALLERY_LOCAL_KEY":anon,"GALLERY_LOCAL_IDENTITIES":json.dumps(identities),
        "GALLERY_EVENT_ID":event,"GALLERY_TITLE":TITLE,
        "GALLERY_PHOTOS":json.dumps([o[4] for o in objects if o[4] is not None])})
    result=subprocess.run(["node","tests/event-gallery-storage-browser.cjs"],cwd=ROOT,env=env,capture_output=True,text=True,timeout=180)
    labels=[x for x in (result.stdout+"\n"+result.stderr).splitlines()
        if x.startswith(("PASS:","FAIL_STAGE:")) and re.fullmatch(r"[A-Za-z0-9 :,_/.-]{1,180}",x)]
    if result.returncode:raise RuntimeError("Actual gallery browser acceptance failed: "+"; ".join(labels[-10:]))
    for line in labels:print(line,flush=True)
    require(sql(f"select count(*) from public.event_participants where event_id='{event}' and user_id='{ids[1]}'")=="0","Organizer removal not persisted")
    require(sql(f"select count(*) from public.event_participants where event_id='{event}' and user_id='{ids[2]}'")=="1","Other attendee unexpectedly affected")
    require(sql("select count(*) from storage.objects where bucket_id='event-attachments'")=="128","Attachment fixtures unexpectedly mutated")
    print("PASS: organizer removal persisted, other attendee and all private objects intact",flush=True)

def main():
    require(os.getenv("GITHUB_ACTIONS")=="true" and os.getenv("RUNNER_ENVIRONMENT")=="github-hosted","Disposable GitHub-hosted runner required")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="gallery-storage-real-") as work:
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
