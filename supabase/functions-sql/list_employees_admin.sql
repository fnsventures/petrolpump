-- Canonical definition of public.list_employees_admin. Edit here, then:
--   node scripts/sql-functions.mjs emit list_employees_admin
create or replace function public.list_employees_admin(p_status text default 'active')
returns table (
  id uuid,
  name text,
  role_display text,
  display_order smallint,
  monthly_salary numeric,
  phone_number text,
  aadhar_number text,
  address text,
  pan_number text,
  pf_number text,
  pf_contribution numeric,
  blood_group text,
  photo_url text,
  photo_drive_file_id text,
  aadhaar_drive_file_id text,
  aadhaar_file_name text,
  date_of_birth date,
  id_valid_from date,
  id_valid_to date,
  is_active boolean
)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  return query
  select
    e.id, e.name, e.role_display, e.display_order, e.monthly_salary, e.phone_number,
    e.aadhar_number, e.address, e.pan_number, e.pf_number, e.pf_contribution, e.blood_group,
    e.photo_url, e.photo_drive_file_id, e.aadhaar_drive_file_id, e.aadhaar_file_name,
    e.date_of_birth, e.id_valid_from, e.id_valid_to, e.is_active
  from public.employees e
  where case coalesce(p_status, 'active')
          when 'all' then true
          when 'inactive' then e.is_active = false
          else e.is_active = true
        end
  order by e.display_order, e.name, e.id;
end;
$$;

comment on function public.list_employees_admin(text) is
  'Admin: full employee rows including identity fields. p_status = active | inactive | all.';

revoke all on function public.list_employees_admin(text) from public, anon;

grant execute on function public.list_employees_admin(text) to authenticated;
