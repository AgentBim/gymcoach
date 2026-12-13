-- Google OAuth creates an identity, not an app role. Existing profiles are untouched.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(new.raw_user_meta_data ->> 'role','') = 'athlete'
     or new.raw_app_meta_data ->> 'provider' = 'google' then
    return new;
  end if;
  insert into public.coaches (id, full_name, email)
    values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name',''), new.email);
  return new;
end;
$$;

create function public.activate_google_coach()
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_name text;
  v_email text;
begin
  if v_user is null then raise exception 'Sign in first'; end if;
  perform pg_advisory_xact_lock(hashtextextended('chalkup:portal:' || v_user::text, 0));
  if exists (select 1 from public.athletes where user_id = v_user) then
    raise exception 'This account is already linked to an athlete';
  end if;
  select coalesce(raw_user_meta_data ->> 'full_name', ''), email into v_name, v_email
    from auth.users where id = v_user and raw_app_meta_data ->> 'provider' = 'google'
    and email_confirmed_at is not null;
  if not found or nullif(v_email, '') is null then raise exception 'Use a verified Google account'; end if;
  insert into public.coaches (id, full_name, email) values (v_user, v_name, v_email) on conflict (id) do nothing;
  return v_user;
end;
$$;
revoke all on function public.activate_google_coach() from public, anon;
grant execute on function public.activate_google_coach() to authenticated;

create or replace function public.claim_athlete_invite(p_invite_token uuid, p_email text)
returns public.athletes language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_email text;
  result public.athletes;
begin
  if v_user is null then raise exception 'Must be signed in to claim an invite'; end if;
  perform pg_advisory_xact_lock(hashtextextended('chalkup:portal:' || v_user::text, 0));
  if exists (select 1 from public.coaches where id = v_user) then
    raise exception 'This account is registered as a coach and cannot accept an athlete invite';
  end if;
  if exists (select 1 from public.athletes where user_id = v_user) then
    raise exception 'This account is already linked to an athlete';
  end if;
  -- The legacy parameter stays for installed clients; the verified account is authoritative.
  select email into v_email from auth.users where id = v_user;
  if nullif(v_email, '') is null then raise exception 'An account email is required'; end if;
  update public.athletes
    set user_id = v_user, email = v_email, invite_token = null
    where invite_token = p_invite_token and user_id is null
    returning * into result;
  if result.id is null then raise exception 'Invalid or already-used invite link'; end if;
  return result;
end;
$$;
revoke all on function public.claim_athlete_invite(uuid,text) from public, anon;
grant execute on function public.claim_athlete_invite(uuid,text) to authenticated;
