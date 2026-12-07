begin;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('np-creative-assets','np-creative-assets',false,10000000,array['image/png'])
on conflict(id) do nothing;
create table public.np_execution_settings (
  creator_id uuid primary key references auth.users(id),
  enabled boolean not null default false,
  automatic boolean not null default false,
  optimize boolean not null default false,
  minimum_clicks integer not null default 100 check(minimum_clicks>0),
  zero_conversion_cents bigint not null default 5000 check(zero_conversion_cents>0),
  ai_model text,
  max_variations integer not null default 100 check(max_variations between 1 and 1000),
  max_image_batch integer not null default 4 check(max_image_batch between 1 and 4),
  notifications boolean not null default true,
  background_reports boolean not null default true,
  max_order_cents bigint not null default 0 check(max_order_cents between 0 and 100000000),
  daily_cents bigint not null default 0 check(daily_cents between 0 and 100000000),
  monthly_cents bigint not null default 0 check(monthly_cents between 0 and 100000000),
  updated_at timestamptz not null default now(),
  check (max_order_cents <= daily_cents and daily_cents <= monthly_cents)
);
create table public.np_execution_jobs (
  id uuid primary key,
  creator_id uuid not null references auth.users(id),
  operation text not null check(operation in ('cpc_purchase','cpc_launch','cpc_update','cpc_pause','cpc_archive','cpc_stop','cpl_cancel')),
  payload jsonb not null,
  reservation_cents bigint not null check(reservation_cents between 0 and 100000000),
  status text not null default 'queued' check(status in ('queued','sending','submitted','failed','review','cancelled')),
  control_epoch bigint not null,
  run_at timestamptz not null default now(),
  provider_id text,
  provider_status text,
  provider_synced_at timestamptz,
  error text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create index np_execution_due on public.np_execution_jobs(creator_id, status, run_at);
create table public.np_execution_reports (
  creator_id uuid primary key references auth.users(id),
  snapshot jsonb not null,
  synced_at timestamptz not null default now()
);
alter table public.np_execution_settings enable row level security;
alter table public.np_execution_jobs enable row level security;
alter table public.np_execution_reports enable row level security;
revoke all on public.np_execution_settings, public.np_execution_jobs, public.np_execution_reports from public, anon, authenticated;
grant select, insert, update on public.np_execution_settings, public.np_execution_jobs, public.np_execution_reports to service_role;

create function public.np_set_execution_settings(p_actor uuid,p_settings jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare s public.np_execution_settings;
begin
  perform public.np_assert_founder(p_actor);
  perform 1 from public.np_controls where singleton for update;
  insert into public.np_execution_settings(creator_id,enabled,automatic,max_order_cents,daily_cents,monthly_cents,optimize,minimum_clicks,zero_conversion_cents,ai_model,max_variations,max_image_batch,notifications,background_reports)
  values(p_actor,(p_settings->>'enabled')::boolean,(p_settings->>'automatic')::boolean,
    (p_settings->>'max_order_cents')::bigint,(p_settings->>'daily_cents')::bigint,(p_settings->>'monthly_cents')::bigint,
    (p_settings->>'optimize')::boolean,(p_settings->>'minimum_clicks')::int,(p_settings->>'zero_conversion_cents')::bigint,
    p_settings->>'ai_model',(p_settings->>'max_variations')::int,(p_settings->>'max_image_batch')::int,
    (p_settings->>'notifications')::boolean,(p_settings->>'background_reports')::boolean)
  on conflict(creator_id) do update set enabled=excluded.enabled,automatic=excluded.automatic,
    max_order_cents=excluded.max_order_cents,daily_cents=excluded.daily_cents,monthly_cents=excluded.monthly_cents,
    optimize=excluded.optimize,minimum_clicks=excluded.minimum_clicks,zero_conversion_cents=excluded.zero_conversion_cents,
    ai_model=excluded.ai_model,max_variations=excluded.max_variations,max_image_batch=excluded.max_image_batch,
    notifications=excluded.notifications,background_reports=excluded.background_reports,updated_at=now()
  returning * into s;
  if not s.enabled then
    update public.np_execution_jobs set status='cancelled',finished_at=now(),error='Spending authority revoked.'
      where creator_id=p_actor and status='queued' and reservation_cents>0;
  end if;
  return to_jsonb(s);
end $$;

create function public.np_queue_execution(p_actor uuid,p_id uuid,p_operation text,p_payload jsonb,p_cents bigint,p_run_at timestamptz)
returns jsonb language plpgsql set search_path='' as $$
declare c public.np_controls; s public.np_execution_settings; j public.np_execution_jobs;
begin
  perform public.np_assert_founder(p_actor);
  select * into c from public.np_controls where singleton for update;
  select * into j from public.np_execution_jobs where id=p_id and creator_id=p_actor;
  if found then
    if j.operation<>p_operation or j.payload<>p_payload or j.reservation_cents<>p_cents then
      raise exception 'IDEMPOTENCY_CONFLICT';
    end if;
    return to_jsonb(j);
  end if;
  if p_cents>0 then
    if c.paused then raise exception 'PAUSED'; end if;
    select * into s from public.np_execution_settings where creator_id=p_actor for update;
    if not found or not s.enabled or p_cents>s.max_order_cents
        or ((p_payload->>'scheduled')::boolean and not s.automatic) then raise exception 'APPROVAL_REQUIRED'; end if;
  end if;
  if p_cents>0 and exists (
    select 1 from public.np_execution_jobs where creator_id=p_actor and operation=p_operation
    and payload->'provider' = p_payload->'provider'
    and (status in ('queued','sending','review') or (status='submitted' and finished_at>now()-interval '5 minutes'))
  ) then raise exception 'IDEMPOTENCY_CONFLICT'; end if;
  insert into public.np_execution_jobs(id,creator_id,operation,payload,reservation_cents,control_epoch,run_at)
  values(p_id,p_actor,p_operation,p_payload,p_cents,c.epoch,greatest(now(),p_run_at)) returning * into j;
  return to_jsonb(j);
end $$;

create function public.np_queue_optimization_pause(p_actor uuid,p_id uuid,p_provider_id text,p_clicks bigint,p_spend bigint)
returns void language plpgsql set search_path='' as $$
declare c public.np_controls; s public.np_execution_settings;
begin
  perform public.np_assert_founder(p_actor);
  select * into c from public.np_controls where singleton for update;
  select * into s from public.np_execution_settings where creator_id=p_actor for update;
  if not found or c.paused or not s.optimize or p_clicks<s.minimum_clicks or p_spend<s.zero_conversion_cents then return; end if;
  if exists(select 1 from public.np_execution_jobs where creator_id=p_actor and operation='cpc_pause'
    and payload->'provider'->>'id'=p_provider_id and
    (status in ('queued','sending','review') or (status in ('submitted','failed') and finished_at>now()-interval '1 hour')))
    then return; end if;
  perform public.np_queue_execution(p_actor,p_id,'cpc_pause',jsonb_build_object(
    'provider',jsonb_build_object('id',p_provider_id),'automatic_pause',true,
    'evidence',jsonb_build_object('clicks',p_clicks,'spend_cents',p_spend,'conversions',0)
  ),0,now());
end $$;

create function public.np_claim_execution(p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare c public.np_controls; s public.np_execution_settings; j public.np_execution_jobs;
declare used_day bigint; used_month bigint;
begin
  perform public.np_assert_founder(p_actor);
  select * into c from public.np_controls where singleton for update;
  select * into s from public.np_execution_settings where creator_id=p_actor for update;
  update public.np_execution_jobs set status='review',error='Submission interrupted. Verify the provider before reconciling.'
    where creator_id=p_actor and status='sending' and started_at<now()-interval '2 minutes';
  select * into j from public.np_execution_jobs where creator_id=p_actor and status='queued'
    and run_at<=now() order by reservation_cents=0 desc,run_at,created_at,id limit 1 for update;
  if not found then return null; end if;
  if j.payload @> '{"automatic_pause":true}' and (c.paused or j.control_epoch<>c.epoch or not coalesce(s.optimize,false)) then
    update public.np_execution_jobs set status='cancelled',error='Automatic optimization was stopped.',finished_at=now() where id=j.id;
    return null;
  end if;
  if j.reservation_cents>0 then
    select coalesce(sum(reservation_cents) filter(where started_at>=date_trunc('day',now(),'UTC') or status in ('review','sending')),0),
           coalesce(sum(reservation_cents) filter(where started_at>=date_trunc('month',now(),'UTC') or status in ('review','sending')),0)
      into used_day,used_month from public.np_execution_jobs where creator_id=p_actor and status in ('sending','submitted','review');
    if c.paused or j.control_epoch<>c.epoch or not coalesce(s.enabled,false)
      or ((j.payload->>'scheduled')::boolean and not s.automatic)
      or j.reservation_cents>s.max_order_cents or used_day+j.reservation_cents>s.daily_cents or used_month+j.reservation_cents>s.monthly_cents then
      update public.np_execution_jobs set status='cancelled',error='Authorization, pause state, or spending limit prevented submission.',finished_at=now() where id=j.id;
      return null;
    end if;
  end if;
  update public.np_execution_jobs set status='sending',started_at=now() where id=j.id returning * into j;
  return to_jsonb(j);
end $$;

create function public.np_check_execution(p_actor uuid,p_id uuid)
returns void language plpgsql set search_path='' as $$
declare c public.np_controls; s public.np_execution_settings; j public.np_execution_jobs;
declare used_day bigint; used_month bigint;
begin
  perform public.np_assert_founder(p_actor);
  select * into c from public.np_controls where singleton for update;
  select * into s from public.np_execution_settings where creator_id=p_actor for update;
  select * into j from public.np_execution_jobs where id=p_id and creator_id=p_actor and status='sending';
  if not found then raise exception 'NOT_FOUND'; end if;
  if j.payload @> '{"automatic_pause":true}' and (c.paused or j.control_epoch<>c.epoch or not coalesce(s.optimize,false)) then raise exception 'PAUSED'; end if;
  if j.reservation_cents>0 then
    select coalesce(sum(reservation_cents) filter(where started_at>=date_trunc('day',now(),'UTC') or status in ('review','sending')),0),
           coalesce(sum(reservation_cents) filter(where started_at>=date_trunc('month',now(),'UTC') or status in ('review','sending')),0)
      into used_day,used_month from public.np_execution_jobs where creator_id=p_actor and status in ('sending','submitted','review');
    if c.paused or j.control_epoch<>c.epoch or not coalesce(s.enabled,false)
      or ((j.payload->>'scheduled')::boolean and not s.automatic) then raise exception 'PAUSED'; end if;
    if j.reservation_cents>s.max_order_cents or used_day>s.daily_cents or used_month>s.monthly_cents
      then raise exception 'CAP_EXCEEDED'; end if;
  end if;
end $$;

create function public.np_finish_execution(p_actor uuid,p_id uuid,p_status text,p_provider_id text,p_error text)
returns jsonb language plpgsql set search_path='' as $$
declare j public.np_execution_jobs;
begin
  perform public.np_assert_founder(p_actor);
  if p_status not in ('submitted','failed','review') then raise exception 'INVALID_INPUT'; end if;
  perform 1 from public.np_controls where singleton for update;
  update public.np_execution_jobs set status=p_status,provider_id=p_provider_id,error=left(p_error,300),finished_at=now()
    where id=p_id and creator_id=p_actor and status='sending' returning * into j;
  if not found then raise exception 'NOT_FOUND'; end if;
  if p_status in ('submitted','review') and coalesce((select notifications from public.np_execution_settings where creator_id=p_actor),true) then
    insert into public.np_records(creator_id,kind,data) values(p_actor,'notification',jsonb_build_object(
      'type','campaign','read',false,'message',replace(j.operation,'_',' ')||' · '||p_status,'created_at',now()));
  end if;
  if p_status='submitted' and j.operation='cpc_purchase' and (j.payload->>'repeats')::int>0 and exists(
    select 1 from public.np_execution_settings s cross join public.np_controls c
    where s.creator_id=p_actor and s.enabled and s.automatic and not c.paused and c.epoch=j.control_epoch
  ) then
    insert into public.np_execution_jobs(id,creator_id,operation,payload,reservation_cents,control_epoch,run_at)
      values(gen_random_uuid(),p_actor,j.operation,
        jsonb_set(j.payload,'{repeats}',to_jsonb((j.payload->>'repeats')::int-1)),
        j.reservation_cents,j.control_epoch,now()+make_interval(days=>(j.payload->>'intervalDays')::int));
  end if;
  return to_jsonb(j);
end $$;

create function public.np_cancel_execution(p_actor uuid,p_id uuid)
returns jsonb language plpgsql set search_path='' as $$
declare j public.np_execution_jobs;
begin
  perform public.np_assert_founder(p_actor);
  update public.np_execution_jobs set status='cancelled',finished_at=now(),error='Cancelled by owner.'
    where id=p_id and creator_id=p_actor and status='queued' returning * into j;
  if not found then raise exception 'NOT_FOUND'; end if;
  return to_jsonb(j);
end $$;

create function public.np_execution_sync_targets(p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
begin
  perform public.np_assert_founder(p_actor);
  if exists(select 1 from public.np_execution_settings where creator_id=p_actor and not background_reports) then return '[]'; end if;
  return coalesce((select jsonb_agg(to_jsonb(j)) from (
    select id,operation,provider_id from public.np_execution_jobs
      where creator_id=p_actor and status='submitted' and provider_id is not null
      and (provider_status is null or provider_status not in ('completed','archived','cancelled','rejected','stopped'))
      order by provider_synced_at nulls first, created_at limit 6
  ) j),'[]');
end $$;

create function public.np_reconcile_execution(p_actor uuid,p_id uuid,p_provider_id text,p_note text)
returns jsonb language plpgsql set search_path='' as $$
declare j public.np_execution_jobs;
begin
  perform public.np_assert_founder(p_actor);
  perform 1 from public.np_controls where singleton for update;
  if p_provider_id is not null and exists(select 1 from public.np_execution_jobs
    where creator_id=p_actor and provider_id=p_provider_id and id<>p_id and operation in ('cpc_purchase','cpc_launch')
    and operation=(select operation from public.np_execution_jobs where id=p_id))
    then raise exception 'IDEMPOTENCY_CONFLICT'; end if;
  update public.np_execution_jobs set status=case when p_provider_id is null then 'failed' else 'submitted' end,
    provider_id=p_provider_id,error=left(p_note,300),finished_at=now()
    where id=p_id and creator_id=p_actor and status='review' returning * into j;
  if not found then raise exception 'NOT_FOUND'; end if;
  return to_jsonb(j);
end $$;

revoke all on function public.np_queue_execution(uuid,uuid,text,jsonb,bigint,timestamptz), public.np_claim_execution(uuid),
  public.np_finish_execution(uuid,uuid,text,text,text),public.np_check_execution(uuid,uuid),
  public.np_set_execution_settings(uuid,jsonb),public.np_reconcile_execution(uuid,uuid,text,text),
  public.np_queue_optimization_pause(uuid,uuid,text,bigint,bigint),public.np_cancel_execution(uuid,uuid),
  public.np_execution_sync_targets(uuid) from public,anon,authenticated;
grant execute on function public.np_queue_execution(uuid,uuid,text,jsonb,bigint,timestamptz), public.np_claim_execution(uuid),
  public.np_finish_execution(uuid,uuid,text,text,text),public.np_check_execution(uuid,uuid),
  public.np_set_execution_settings(uuid,jsonb),public.np_reconcile_execution(uuid,uuid,text,text),
  public.np_queue_optimization_pause(uuid,uuid,text,bigint,bigint),public.np_cancel_execution(uuid,uuid),
  public.np_execution_sync_targets(uuid) to service_role;
commit;
