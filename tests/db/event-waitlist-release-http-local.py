"""Re-use #66's real Auth/PostgREST acceptance against #70's exact versioned release.
GitHub-hosted disposable Supabase only; never use hosted project credentials.
"""
import runpy
from pathlib import Path
HERE=Path(__file__).resolve().parent
ROOT=HERE.parent.parent
H=runpy.run_path(str(HERE/"event-waitlist-http-local.py"))
sql, require=H["sql"],H["require"]
def install_release():
    verify="""do $$begin if current_database()<>'postgres' or current_user<>'postgres'
      or to_regnamespace('private') is not null or exists(select from auth.users)
      or exists(select from pg_class where relnamespace='public'::regnamespace and relkind in ('r','p'))
      then raise exception 'Fresh disposable Supabase required';end if;end$$;
      create schema private;
      alter default privileges in schema public revoke all on tables from anon,authenticated;
      alter default privileges in schema public revoke execute on functions from anon,authenticated;
      grant usage on schema private to authenticated;"""
    fixture=(HERE/"event-waitlist-release-fixture.sql").read_text()
    start=fixture.index("create table public.profiles(")
    end=fixture.index("insert into public.profiles(id)",start)
    sql(verify+"\n"+fixture[start:end])
    sql((ROOT/"supabase/release-candidates/20270101075100_event_waitlist.sql").read_text())
    require(sql("select count(*)=4 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where (n.nspname,p.proname) in (('private','enforce_event_participant_capacity'),('public','enforce_event_capacity'),('private','prevent_event_capacity_below_attendance'),('public','prevent_capacity_below_attendance')) and p.prosecdef")=="t","Exact release legacy trigger context not installed")
    sql("notify pgrst, 'reload schema';")
    print("PASS: exact versioned release migration on catalog-informed legacy triggers in disposable Supabase",flush=True)
if __name__=="__main__":
    H["main"].__globals__["install"]=install_release
    H["main"]()
