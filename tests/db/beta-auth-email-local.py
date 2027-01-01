"""Exact email-confirmation and recovery acceptance on a disposable CI Auth stack.
No hosted configuration, identities, external email or tokens in logs.
"""
import base64, hashlib, html.parser, http.client, json, os, re, runpy, secrets, subprocess, tempfile, time, urllib.parse, uuid
from pathlib import Path
HERE=Path(__file__).resolve().parent
ROOT=HERE.parent.parent
H=runpy.run_path(str(HERE/"unified-contact-local-auth.py"))
require,checked,local_config,call=H["require"],H["checked_cli_result"],H["local_config"],H["call"]
LANDING="http://127.0.0.1:8765/Zazimo/"
INVITE="10000000-0000-4000-8000-000000000001"
def target_urls():
    # Evaluate the real return URL helper, not a separately invented URL.
    js="""const fs=require('node:fs');const s=fs.readFileSync('index.html','utf8');
const a=s.indexOf('function authEmailReturnURL('),b=s.indexOf('const confirmationLanding=',a);
if(a<0||b<=a)process.exit(2);
const fn=new Function(s.slice(a,b)+'\\nreturn authEmailReturnURL;')();
const origin='http://127.0.0.1:8765',url=origin+'/Zazimo/index.html?event='+process.argv[1]+'&ignored=1';
console.log(JSON.stringify({signup:fn('signup',url,origin),recovery:fn('recovery',url,origin)}));"""
    r=subprocess.run(["node","-e",js,INVITE],cwd=ROOT,capture_output=True,text=True,timeout=10)
    require(r.returncode==0,"Actual client redirect helper failed")
    urls=json.loads(r.stdout)
    for k,target in urls.items():
        require(target==LANDING+"?event="+INVITE+"&auth_return="+k,"Unexpected exact client redirect")
    return urls
def configure(work,urls,cli):
    path=Path(work)/"supabase/config.toml"
    if not path.exists():checked(cli("config","convert","--to","toml"),"Local config conversion failed")
    text=path.read_text()
    def set_key(section,key,value):
        nonlocal text
        pattern=r"(?ms)(^\["+re.escape(section)+r"\]\s*\n)(.*?)(?=^\[|\Z)"
        match=re.search(pattern,text);require(match is not None,"Missing local config section "+section)
        body=match.group(2)
        line=r"(?m)^"+re.escape(key)+r"\s*=.*$"
        if re.search(line,body):body=re.sub(line,key+" = "+value,body,count=1)
        else:body=key+" = "+value+"\n"+body
        text=text[:match.start(2)]+body+text[match.end(2):]
    set_key("auth","site_url",json.dumps(LANDING))
    set_key("auth","additional_redirect_urls",json.dumps(list(urls.values())))
    set_key("auth.email","enable_confirmations","true")
    set_key("auth.email","max_frequency",json.dumps("1s"))
    path.write_text(text)
class Links(html.parser.HTMLParser):
    def __init__(self):super().__init__();self.urls=[]
    def handle_starttag(self,tag,attrs):
        if tag=="a":
            href=dict(attrs).get("href")
            if href:self.urls.append(href)
def mail_json(path):
    conn=http.client.HTTPConnection("127.0.0.1",54324,timeout=8)
    try:
        conn.request("GET",path,headers={"Accept":"application/json"})
        res=conn.getresponse();data=res.read();require(res.status==200,"Local Mailpit unavailable")
        return json.loads(data)
    finally:conn.close()
def captured_link(address,seen,kind):
    for _ in range(60):
        rows=mail_json("/api/v1/messages").get("messages") or []
        for row in rows:
            mid=row.get("ID");recipients=row.get("To") or []
            if not mid or mid in seen or not any(r.get("Address")==address for r in recipients):continue
            seen.add(mid);message=mail_json("/api/v1/message/"+urllib.parse.quote(mid,safe=""))
            parser=Links();parser.feed(message.get("HTML") or "")
            for link in parser.urls:
                u=urllib.parse.urlsplit(link)
                q=urllib.parse.parse_qs(u.query)
                if u.scheme=="http" and u.hostname in ("localhost","127.0.0.1") and u.port==54321 and u.path=="/auth/v1/verify" and q.get("type")==[kind]:
                    require(bool(q.get("token")),"Email verify link lacks token")
                    return u
        time.sleep(0.5)
    raise RuntimeError("Exact local email not captured: "+kind)
def verify_link(u,target,kind):
    # No redirect following, proxy or external target. Inspect only the
    # local provider redirect. Never print token or raw URL.
    conn=http.client.HTTPConnection("127.0.0.1",54321,timeout=12)
    try:
        conn.request("GET",u.path+"?"+u.query)
        res=conn.getresponse();res.read()
        require(res.status in (302,303,307,308),"Auth verify did not redirect")
        location=res.getheader("Location") or ""
        actual=urllib.parse.urlsplit(location);expected=urllib.parse.urlsplit(target)
        require((actual.scheme,actual.netloc,actual.path)==(expected.scheme,expected.netloc,expected.path),"Confirmation landed on wrong origin/path")
        q=urllib.parse.parse_qs(actual.query);fq=urllib.parse.parse_qs(actual.fragment)
        require(q.get("event")==[INVITE] and q.get("auth_return")==[kind],"Invitation or return marker lost")
        require(not any(k in q or k in fq for k in ("error","error_code")),"Auth returned error")
        return q
    finally:conn.close()
def exercise(cfg,urls):
    anon=cfg["ANON_KEY"]
    addr="beta-"+uuid.uuid4().hex+"@example.test";old=secrets.token_urlsafe(27)+"Aa1!";new=secrets.token_urlsafe(27)+"Bb2!"
    seen=set()
    status,signup=call("/auth/v1/signup?redirect_to="+urllib.parse.quote(urls["signup"],safe=""),anon,anon,{"email":addr,"password":old})
    require(status in (200,201) and isinstance(signup,dict) and not signup.get("access_token"),"Signup was not confirmation-gated")
    status,_=call("/auth/v1/token?grant_type=password",anon,anon,{"email":addr,"password":old})
    require(status>=400,"Unconfirmed account could sign in")
    verify_link(captured_link(addr,seen,"signup"),urls["signup"],"signup")
    status,login=call("/auth/v1/token?grant_type=password",anon,anon,{"email":addr,"password":old})
    require(status==200 and login.get("user",{}).get("email")==addr,"Confirmed account could not sign in")
    print("PASS: real signup email captured, exact invite preserved, manual sign-in works",flush=True)
    time.sleep(2)
    verifier=secrets.token_urlsafe(48)
    challenge=base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    status,_=call("/auth/v1/recover?redirect_to="+urllib.parse.quote(urls["recovery"],safe=""),anon,anon,{"email":addr,"code_challenge":challenge,"code_challenge_method":"s256"})
    require(status in (200,204),"Recovery request failed")
    q=verify_link(captured_link(addr,seen,"recovery"),urls["recovery"],"recovery")
    require(len(q.get("code",[]))==1,"PKCE recovery code missing")
    status,session=call("/auth/v1/token?grant_type=pkce",anon,anon,{"auth_code":q["code"][0],"code_verifier":verifier})
    require(status==200 and session.get("access_token"),"PKCE exchange failed")
    status,_=call("/auth/v1/user",anon,session["access_token"],{"password":new},method="PUT")
    require(status==200,"Recovery password change failed")
    status,_=call("/auth/v1/token?grant_type=password",anon,anon,{"email":addr,"password":old})
    require(status>=400,"Old password remained usable")
    status,login=call("/auth/v1/token?grant_type=password",anon,anon,{"email":addr,"password":new})
    require(status==200 and login.get("user",{}).get("email")==addr,"Recovered account could not sign in")
    print("PASS: real recovery email, exact landing, PKCE exchange and new-password sign-in",flush=True)
def main():
    require(os.getenv("GITHUB_ACTIONS")=="true" and os.getenv("RUNNER_ENVIRONMENT")=="github-hosted","Disposable GitHub-hosted runner required")
    os.umask(0o077);urls=target_urls()
    with tempfile.TemporaryDirectory(prefix="beta-auth-mail-") as work:
        def cli(*args):
            return subprocess.run(["supabase",*args],cwd=work,capture_output=True,text=True,timeout=600,env={k:os.environ[k] for k in ("PATH","HOME","CI") if k in os.environ})
        checked(cli("init"),"Local Supabase initialization failed")
        configure(work,urls,cli)
        try:
            checked(cli("start","-x","studio,postgres-meta,edge-runtime,realtime,logflare,vector,supavisor"),"Local Supabase startup failed")
            cfg=local_config(checked(cli("status","-o","json"),"Local status failed").stdout)
            exercise(cfg,urls)
        finally:
            checked(cli("stop","--no-backup"),"Could not discard local stack")
            print("PASS: disposable Auth stack and captured mail discarded",flush=True)
if __name__=="__main__":main()
