-- =====================================================================
-- Arlet: cuentas, perfiles y datos privados en Supabase.
-- Pégalo completo en Supabase → SQL Editor → New query → Run.
-- Se puede ejecutar más de una vez sin romper nada.
-- =====================================================================

-- ---------- 1. Perfiles: una fila por persona ----------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  nombre text,
  apodo text,
  rol text not null default 'usuaria' check (rol in ('usuaria', 'admin')),
  estado text not null default 'activa' check (estado in ('activa', 'suspendida')),
  zona_horaria text not null default 'America/Lima',
  ocupacion text,
  areas text[] not null default '{}',
  rutina jsonb not null default '{}',
  tono text not null default 'cercano' check (tono in ('cercano', 'directo')),
  autonomia int not null default 1 check (autonomia between 1 and 3),
  onboarding_completo boolean not null default false,
  extra jsonb not null default '{}',    -- el resto del perfil que usa la app (plan, uso del mes, preferencias)
  resumen jsonb not null default '{}',  -- solo conteos para el panel de admin; nunca contenido
  creado timestamptz not null default now(),
  ultimo_acceso timestamptz
);
alter table public.profiles enable row level security;

drop policy if exists "dueña lee su perfil" on public.profiles;
create policy "dueña lee su perfil" on public.profiles
  for select to authenticated using ((select auth.uid()) = id);
drop policy if exists "dueña edita su perfil" on public.profiles;
create policy "dueña edita su perfil" on public.profiles
  for update to authenticated using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

-- Nadie puede cambiar su propio rol ni su estado: esas dos columnas no se pueden editar desde la app.
revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (nombre, apodo, zona_horaria, ocupacion, areas, rutina, tono, autonomia, onboarding_completo, extra, resumen, ultimo_acceso)
  on public.profiles to authenticated;

-- Al registrarse alguien, se crea su perfil solo.
create or replace function public.crear_perfil()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, nombre)
  values (new.id, coalesce(nullif(new.raw_user_meta_data ->> 'nombre', ''), split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists al_crear_usuaria on auth.users;
create trigger al_crear_usuaria after insert on auth.users
  for each row execute function public.crear_perfil();

-- Perfiles para cuentas que ya existían antes de este archivo.
insert into public.profiles (id, nombre)
select u.id, coalesce(nullif(u.raw_user_meta_data ->> 'nombre', ''), split_part(u.email, '@', 1))
from auth.users u on conflict (id) do nothing;

-- ---------- 2. Datos privados: tareas, reuniones, metas, diario, memoria ----------
create table if not exists public.documentos (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id text not null,
  k text not null,                  -- tipo: registro, meta, checkin, diario, memoria, correccion
  data jsonb not null default '{}',
  actualizado timestamptz not null default now(),
  primary key (user_id, id)
);
alter table public.documentos enable row level security;
drop policy if exists "solo la dueña" on public.documentos;
create policy "solo la dueña" on public.documentos
  for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
revoke all on public.documentos from anon, authenticated;
grant select, insert, update, delete on public.documentos to authenticated;
-- Sin excepción para admins: nadie más que la dueña lee estos datos.

-- ---------- 3. Administración: solo datos de cuenta y conteos ----------
create or replace function public.es_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = auth.uid() and rol = 'admin' and estado = 'activa');
$$;

create table if not exists public.admin_log (
  id bigint generated always as identity primary key,
  fecha timestamptz not null default now(),
  admin uuid,
  accion text not null,
  objetivo uuid,
  detalle text
);
alter table public.admin_log enable row level security;
drop policy if exists "admins leen la bitácora" on public.admin_log;
create policy "admins leen la bitácora" on public.admin_log
  for select to authenticated using (public.es_admin());
revoke all on public.admin_log from anon, authenticated;
grant select on public.admin_log to authenticated;

-- Lista de cuentas para el panel: nombre, correo, fechas, rol, estado y conteos. Nada de contenido.
create or replace function public.admin_cuentas()
returns table (id uuid, nombre text, email text, rol text, estado text, creado timestamptz, ultimo_acceso timestamptz, resumen jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.es_admin() then raise exception 'Solo para administradoras' using errcode = '42501'; end if;
  return query
    select p.id, coalesce(nullif(p.apodo, ''), p.nombre), u.email::text, p.rol, p.estado, p.creado, p.ultimo_acceso, p.resumen
    from public.profiles p join auth.users u on u.id = p.id
    order by p.ultimo_acceso desc nulls last;
end $$;

-- Suspender, reactivar o cambiar el rol de OTRA cuenta. Queda en la bitácora.
create or replace function public.admin_cambiar(objetivo uuid, campo text, valor text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.es_admin() then raise exception 'Solo para administradoras' using errcode = '42501'; end if;
  if objetivo = auth.uid() then raise exception 'No puedes cambiar tu propia cuenta desde el panel' using errcode = '42501'; end if;
  if campo = 'rol' and valor in ('usuaria', 'admin') then
    update public.profiles set rol = valor where id = objetivo;
  elsif campo = 'estado' and valor in ('activa', 'suspendida') then
    update public.profiles set estado = valor where id = objetivo;
  else
    raise exception 'Cambio no permitido' using errcode = '22023';
  end if;
  insert into public.admin_log (admin, accion, objetivo, detalle)
  values (auth.uid(), case when campo = 'rol' then 'rol' when valor = 'suspendida' then 'suspender' else 'reactivar' end, objetivo, valor);
end $$;

-- Cupos de la oferta de fundadora usados (solo un número).
create or replace function public.cupos_fundadora()
returns int language sql stable security definer set search_path = '' as $$
  select count(*)::int from public.profiles
  where extra -> 'plan' ->> 'id' = 'fundadora' or coalesce((extra -> 'plan' ->> 'era_fundadora')::boolean, false);
$$;

-- Eliminar la propia cuenta y todos sus datos.
create or replace function public.eliminar_mi_cuenta()
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from auth.users where id = auth.uid();
end $$;

revoke all on function public.admin_cuentas(), public.admin_cambiar(uuid, text, text), public.cupos_fundadora(), public.eliminar_mi_cuenta(), public.es_admin() from public, anon;
grant execute on function public.admin_cuentas(), public.admin_cambiar(uuid, text, text), public.cupos_fundadora(), public.eliminar_mi_cuenta(), public.es_admin() to authenticated;
