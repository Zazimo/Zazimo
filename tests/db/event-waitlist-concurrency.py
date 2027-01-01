"""Concurrent queue retry vs departure/direct join; only a disposable PostgreSQL fixture."""
import os, subprocess, time
from concurrent.futures import ThreadPoolExecutor
P=["psql","-X","-qAt","-v","ON_ERROR_STOP=1"]
def uid(n): return f"00000000-0000-4000-8000-{n:012d}"
event="10000000-0000-4000-8000-000000000006"
def query(n,sql):
    return f"begin; set local statement_timeout='10s'; set local role authenticated; select set_config('request.jwt.claim.sub','{uid(n)}',true); {sql}; commit;"
def run(sql,ok=True):
    p=subprocess.run(P,input=sql,text=True,capture_output=True,timeout=15)
    if ok and p.returncode: raise AssertionError(p.stderr+p.stdout)
    return p
def rpc(n,action):return f"select public.event_waitlist_action('{event}','{action}');"
run(query(2,rpc(2,"join")));run(query(3,rpc(3,"join")))
# A acquires event row lock before deleting its attendance; C's repeated queue
# join and D's stale direct join are dispatched while A's transaction is open.
leader=subprocess.Popen(P,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,bufsize=1)
leader.stdin.write(query(1,f"select id from public.events where id='{event}' for update; \n\\echo LOCKED\n delete from public.event_participants where event_id='{event}' and user_id=auth.uid(); select pg_sleep(1)"))
leader.stdin.write("\n");leader.stdin.close()
for line in leader.stdout:
    if line.strip()=="LOCKED":break
else:raise AssertionError("leader failed before obtaining lock: "+leader.stderr.read())
with ThreadPoolExecutor(max_workers=2) as pool:
    repeat=pool.submit(run,query(3,rpc(3,"join")))
    direct=pool.submit(run,query(4,f"insert into public.event_participants(event_id,user_id) values('{event}',auth.uid())"),False)
    c=repeat.result();d=direct.result()
assert leader.wait(timeout=15)==0,leader.stderr.read()
assert d.returncode and ("Waitlist has priority" in d.stderr or "full" in d.stderr),d.stderr
assert '"state": "waiting"' in c.stdout and '"position": 1' in c.stdout,c.stdout
final=run(f"select user_id from public.event_participants where event_id='{event}'; select count(*) from private.event_waitlist_promotions where event_id='{event}'; select count(*) from private.event_waitlist where event_id='{event}';").stdout.strip().splitlines()
assert final==[uid(2),"1","1"],final
print("Concurrent promotion, retry and stale direct join preserve FIFO and capacity")
