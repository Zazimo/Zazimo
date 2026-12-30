-- Verify the intended owner and membership behavior after changing only the upload policy.
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
insert into storage.objects values ('community-photos','10000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001/owner.jpg');
do $$ begin
  begin
    insert into storage.objects values ('community-photos','10000000-0000-4000-8000-000000000002/00000000-0000-4000-8000-000000000001/wrong-group.jpg');
    raise exception 'Unrelated group upload was permitted';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into storage.objects values ('community-photos','10000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002/wrong-author.jpg');
    raise exception 'Another user folder was permitted';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into storage.objects values ('event-attachments','10000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001/wrong-bucket.jpg');
    raise exception 'Unrelated bucket was permitted';
  exception when insufficient_privilege then null;
  end;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',false);
insert into storage.objects values ('community-photos','10000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002/member.jpg');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',false);
do $$ begin
  begin
    insert into storage.objects values ('community-photos','10000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000003/nonmember.jpg');
    raise exception 'Nonmember upload was permitted';
  exception when insufficient_privilege then null;
  end;
end $$;
set role anon;
select set_config('request.jwt.claim.sub','',false);
do $$ begin
  begin
    insert into storage.objects values ('community-photos','10000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001/guest.jpg');
    raise exception 'Anonymous upload was permitted';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
do $$ begin
  if (select count(*) from storage.objects)<>2 then raise exception 'Unexpected fixture object count'; end if;
end $$;
select 'Community photo owner and membership policy checks passed' as result;
