-- Carousels, step 7b part 1 of 2 (nothing is sent by this step). A manager or an admin adds pictures, builds a carousel of 2 to 10 picture cards (one line of text and up to
-- two quick-reply buttons on each), someone else approves it (draft -> in review -> approved, like videos and messages), and a WhatsApp library message can carry one
-- approved carousel (never together with a video); the message text is the intro above the cards. A Timeline step whose message needs a carousel is skipped, with the
-- reason, while no approved carousel is ready. Real sending of a carousel is NOT built yet (part 2): such a message is only ever simulated, even to a test number.
-- Pictures live in the database (media_image_files, never readable by a signed-in person directly). Limits: JPEG or PNG only (checked by the file's own bytes),
-- at most 5 MB each, 200 MB a business; all pictures in one carousel must have the same shape. A real business starts with none of it: nothing is pre-filled.
--
-- Rolling back: restore flow_tick and link_message_video from 20270101000800; alter table message_templates drop column carousel_id;
-- drop functions add_image, delete_image, image_preview, save_carousel, set_carousel_status, delete_carousel, link_message_carousel, private.image_info, private.carousel_actor;
-- drop tables media_carousel_cards, media_carousels, media_image_files, media_images.

create table public.media_images (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  file_name text not null check (char_length(file_name) between 1 and 200),
  mime text not null check (mime in ('image/jpeg', 'image/png')),
  width int not null check (width between 1 and 8000),
  height int not null check (height between 1 and 8000),
  size_bytes int not null check (size_bytes between 1 and 5242880),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  is_sample boolean not null default false,
  created_by uuid references public.profiles on delete set null,
  created_at timestamptz not null default now()
);
create index media_images_business_idx on public.media_images (business_id, created_at desc);
create index media_images_created_by_idx on public.media_images (created_by);
alter table public.media_images enable row level security;
create policy media_images_read on public.media_images for select to authenticated
  using ((select private.is_active()) and business_id = (select private.my_business_id()));
revoke all on public.media_images from public, anon, authenticated;
grant select on public.media_images to authenticated;

create table public.media_image_files (
  image_id uuid primary key references public.media_images on delete cascade,
  business_id uuid not null references public.businesses on delete cascade,
  bytes bytea not null
);
create index media_image_files_business_idx on public.media_image_files (business_id);
alter table public.media_image_files enable row level security;
revoke all on public.media_image_files from public, anon, authenticated, service_role;

create table public.media_carousels (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  course_id uuid references public.courses on delete set null,   -- a label only; a message decides where a carousel is used
  status text not null default 'draft' check (status in ('draft', 'in_review', 'approved', 'retired')),
  version int not null default 1,
  is_sample boolean not null default false,
  created_by uuid references public.profiles on delete set null,
  created_at timestamptz not null default now(),
  updated_by uuid references public.profiles on delete set null,
  updated_at timestamptz not null default now(),
  approved_by uuid references public.profiles on delete set null,
  approved_at timestamptz
);
create index media_carousels_business_idx on public.media_carousels (business_id, status);
create index media_carousels_course_idx on public.media_carousels (course_id);
create index media_carousels_created_by_idx on public.media_carousels (created_by);
create index media_carousels_updated_by_idx on public.media_carousels (updated_by);
create index media_carousels_approved_by_idx on public.media_carousels (approved_by);
alter table public.media_carousels enable row level security;
create policy media_carousels_read on public.media_carousels for select to authenticated
  using ((select private.is_active()) and business_id = (select private.my_business_id()));
revoke all on public.media_carousels from public, anon, authenticated;
grant select on public.media_carousels to authenticated;

create table public.media_carousel_cards (
  id uuid primary key default gen_random_uuid(),
  carousel_id uuid not null references public.media_carousels on delete cascade,
  business_id uuid not null references public.businesses on delete cascade,
  position int not null check (position between 1 and 10),
  image_id uuid not null references public.media_images on delete restrict,   -- a picture on a card can never be deleted from under it
  body text not null check (char_length(body) between 1 and 160 and body !~ '[\x00-\x1f\x7f]'),
  button_1 text check (button_1 is null or (char_length(button_1) between 1 and 25 and button_1 !~ '[\x00-\x1f\x7f]')),
  button_2 text check (button_2 is null or (char_length(button_2) between 1 and 25 and button_2 !~ '[\x00-\x1f\x7f]')),
  check (button_2 is null or button_1 is not null),
  unique (carousel_id, position)
);
create index media_carousel_cards_business_idx on public.media_carousel_cards (business_id);
create index media_carousel_cards_image_idx on public.media_carousel_cards (image_id);
alter table public.media_carousel_cards enable row level security;
create policy media_carousel_cards_read on public.media_carousel_cards for select to authenticated
  using ((select private.is_active()) and business_id = (select private.my_business_id()));
revoke all on public.media_carousel_cards from public, anon, authenticated;
grant select on public.media_carousel_cards to authenticated;

alter table public.message_templates add column carousel_id uuid references public.media_carousels on delete restrict;   -- a linked carousel can never be deleted from under a message
alter table public.message_templates add constraint message_templates_one_attachment check (video_id is null or carousel_id is null);
create index message_templates_carousel_idx on public.message_templates (carousel_id) where carousel_id is not null;

create function private.carousel_actor() returns uuid language plpgsql stable security definer set search_path = '' as $$
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) not in ('admin', 'manager') then raise exception 'Only a manager or an admin can change pictures and carousels' using errcode = '42501'; end if;
  return (select private.my_business_id());
end $$;

-- What a file really is, read from its own bytes: {"mime", "w", "h"} for a JPEG or a PNG, otherwise null. Only the start of the file is read.
create function private.image_info(p bytea) returns jsonb language plpgsql immutable set search_path = '' as $$
declare n int := octet_length(p); i int; m int; len int; w bigint; h bigint;
begin
  if n >= 24 and substring(p from 1 for 8) = '\x89504e470d0a1a0a'::bytea and substring(p from 13 for 4) = '\x49484452'::bytea then
    w := get_byte(p, 16)::bigint * 16777216 + get_byte(p, 17) * 65536 + get_byte(p, 18) * 256 + get_byte(p, 19);
    h := get_byte(p, 20)::bigint * 16777216 + get_byte(p, 21) * 65536 + get_byte(p, 22) * 256 + get_byte(p, 23);
    return jsonb_build_object('mime', 'image/png', 'w', w, 'h', h);
  end if;
  if n >= 4 and get_byte(p, 0) = 255 and get_byte(p, 1) = 216 and get_byte(p, 2) = 255 then
    i := 2;
    while i + 3 < n loop
      if get_byte(p, i) <> 255 then return null; end if;
      m := get_byte(p, i + 1);
      if m = 255 then i := i + 1; continue; end if;                                   -- padding
      if m = 216 or m = 1 or (m between 208 and 215) then i := i + 2; continue; end if;   -- markers with no length
      if m = 217 or m = 218 then return null; end if;                                  -- the end, or the picture data, before any size
      len := get_byte(p, i + 2) * 256 + get_byte(p, i + 3);
      if m between 192 and 207 and m not in (196, 200, 204) then
        if i + 8 >= n then return null; end if;
        h := get_byte(p, i + 5) * 256 + get_byte(p, i + 6); w := get_byte(p, i + 7) * 256 + get_byte(p, i + 8);
        return jsonb_build_object('mime', 'image/jpeg', 'w', w, 'h', h);
      end if;
      if len < 2 then return null; end if;
      i := i + 2 + len;
    end loop;
  end if;
  return null;
end $$;

create function public.add_image(p_name text, p_file_name text, p_bytes bytea) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := private.carousel_actor(); v_name text := btrim(coalesce(p_name, '')); v_file text := btrim(coalesce(p_file_name, '')); v_size int; v_info jsonb; v_row public.media_images;
begin
  if char_length(v_name) not between 1 and 60 or v_name ~ '[\x00-\x1f\x7f]' then raise exception 'Give the picture a name of 1 to 60 characters' using errcode = '22023'; end if;
  if p_bytes is null or octet_length(p_bytes) = 0 then raise exception 'Choose a picture file' using errcode = '22023'; end if;
  v_size := octet_length(p_bytes);
  if v_size > 5242880 then raise exception 'The picture is bigger than 5 MB. Make it smaller and try again' using errcode = '22023'; end if;
  v_info := private.image_info(p_bytes);
  if v_info is null then raise exception 'This does not look like a JPEG or a PNG picture. Save it as JPEG or PNG and try again' using errcode = '22023'; end if;
  if (v_info ->> 'w')::bigint not between 1 and 8000 or (v_info ->> 'h')::bigint not between 1 and 8000 then raise exception 'The picture must be no more than 8000 pixels wide or high' using errcode = '22023'; end if;
  if (select coalesce(sum(size_bytes), 0) from public.media_images where business_id = v_biz) + v_size > 209715200 then
    raise exception 'The picture space (200 MB) is full. Remove a picture first' using errcode = '22023'; end if;
  v_file := regexp_replace(regexp_replace(v_file, '[\x00-\x1f\x7f]', '', 'g'), '^.*[\\/]', '');
  if v_file = '' then v_file := 'picture'; end if;
  v_file := left(v_file, 200);
  insert into public.media_images (business_id, name, file_name, mime, width, height, size_bytes, sha256, created_by)
    values (v_biz, v_name, v_file, v_info ->> 'mime', (v_info ->> 'w')::int, (v_info ->> 'h')::int, v_size, encode(sha256(p_bytes), 'hex'), auth.uid()) returning * into v_row;
  insert into public.media_image_files (image_id, business_id, bytes) values (v_row.id, v_biz, p_bytes);
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Added a picture', format('%s (%s KB)', v_name, (v_size + 1023) / 1024));
  return jsonb_build_object('id', v_row.id);
end $$;

-- A picture no card uses can be removed; the file goes with it.
create function public.delete_image(p_id uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := private.carousel_actor(); v_row public.media_images;
begin
  select * into v_row from public.media_images where id = p_id and business_id = v_biz for update;
  if not found then raise exception 'Picture not found' using errcode = '42501'; end if;
  if exists (select 1 from public.media_carousel_cards c where c.image_id = p_id) then raise exception 'A carousel still uses this picture. Take it off the card first' using errcode = '22023'; end if;
  delete from public.media_images where id = p_id;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Removed a picture', v_row.name);
end $$;

-- The picture for a person's own preview (any active member of the business).
create function public.image_preview(p_id uuid) returns table (mime text, bytes bytea) language plpgsql stable security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id());
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  return query select i.mime, f.bytes from public.media_images i join public.media_image_files f on f.image_id = i.id where i.id = p_id and i.business_id = v_biz;
end $$;

-- Creates a carousel (p_id null) or replaces the name, course and all cards of one. p_cards: [{"imageId", "text", "buttons": ["label", ...]}], 2 to 10 of them.
-- An approved carousel goes back to draft when it is changed. Every card has the same number of buttons, and every picture has the same shape.
create function public.save_carousel(p_id uuid, p_version int, p_name text, p_course uuid, p_cards jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_biz uuid := private.carousel_actor(); v_name text := btrim(coalesce(p_name, '')); v_row public.media_carousels; c jsonb; i int := 0; v_n int; v_text text; v_b1 text; v_b2 text;
  v_buttons int := null; v_nb int; v_img public.media_images; v_ratio numeric; v_first numeric;
begin
  if char_length(v_name) not between 1 and 60 or v_name ~ '[\x00-\x1f\x7f]' then raise exception 'Give the carousel a name of 1 to 60 characters' using errcode = '22023'; end if;
  if p_course is not null and not exists (select 1 from public.courses co where co.id = p_course and co.business_id = v_biz) then raise exception 'Choose a course from the list, or all courses' using errcode = '22023'; end if;
  if p_cards is null or jsonb_typeof(p_cards) <> 'array' then raise exception 'Add the cards of the carousel' using errcode = '22023'; end if;
  v_n := jsonb_array_length(p_cards);
  if v_n < 2 then raise exception 'A carousel needs at least 2 cards' using errcode = '22023'; end if;
  if v_n > 10 then raise exception 'A carousel can have at most 10 cards' using errcode = '22023'; end if;
  if p_id is null then
    insert into public.media_carousels (business_id, name, course_id, created_by, updated_by) values (v_biz, v_name, p_course, auth.uid(), auth.uid()) returning * into v_row;
  else
    select * into v_row from public.media_carousels where id = p_id and business_id = v_biz for update;
    if not found then raise exception 'Carousel not found' using errcode = '42501'; end if;
    if v_row.status = 'retired' then raise exception 'A retired carousel cannot be changed. Bring it back to draft first' using errcode = '22023'; end if;
    if p_version is distinct from v_row.version then raise exception 'Someone else changed this carousel. Reload it and try again' using errcode = '40001'; end if;
    update public.media_carousels set name = v_name, course_id = p_course, status = 'draft', approved_by = null, approved_at = null, version = version + 1, updated_by = auth.uid(), updated_at = now()
      where id = p_id returning * into v_row;
    delete from public.media_carousel_cards where carousel_id = p_id;
  end if;
  for c in select value from jsonb_array_elements(p_cards) loop
    i := i + 1;
    if jsonb_typeof(c) <> 'object' then raise exception 'Card %: something is wrong with this card', i using errcode = '22023'; end if;
    v_text := btrim(coalesce(c ->> 'text', ''));
    if char_length(v_text) not between 1 and 160 or v_text ~ '[\x00-\x1f\x7f]' then raise exception 'Card %: write one line of 1 to 160 characters', i using errcode = '22023'; end if;
    if coalesce(c ->> 'imageId', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'Card %: choose a picture', i using errcode = '22023'; end if;
    select * into v_img from public.media_images where id = (c ->> 'imageId')::uuid and business_id = v_biz;
    if not found then raise exception 'Card %: choose a picture from the list', i using errcode = '22023'; end if;
    v_ratio := v_img.width::numeric / v_img.height;
    if i = 1 then v_first := v_ratio; elsif v_ratio / v_first not between 0.98 and 1.02 then
      raise exception 'Card %: this picture has a different shape from the first card. Every picture in a carousel must have the same shape', i using errcode = '22023'; end if;
    if c -> 'buttons' is not null and jsonb_typeof(c -> 'buttons') <> 'array' then raise exception 'Card %: something is wrong with the buttons', i using errcode = '22023'; end if;
    v_nb := coalesce(jsonb_array_length(c -> 'buttons'), 0);
    if v_nb > 2 then raise exception 'Card %: at most 2 buttons', i using errcode = '22023'; end if;
    if v_buttons is null then v_buttons := v_nb; elsif v_buttons <> v_nb then raise exception 'Card %: every card must have the same number of buttons', i using errcode = '22023'; end if;
    v_b1 := case when v_nb >= 1 then btrim(c -> 'buttons' ->> 0) end; v_b2 := case when v_nb >= 2 then btrim(c -> 'buttons' ->> 1) end;
    if (v_nb >= 1 and (char_length(coalesce(v_b1, '')) not between 1 and 25 or v_b1 ~ '[\x00-\x1f\x7f]')) or (v_nb >= 2 and (char_length(coalesce(v_b2, '')) not between 1 and 25 or v_b2 ~ '[\x00-\x1f\x7f]')) then
      raise exception 'Card %: a button label is 1 to 25 characters', i using errcode = '22023'; end if;
    insert into public.media_carousel_cards (carousel_id, business_id, position, image_id, body, button_1, button_2) values (v_row.id, v_biz, i, v_img.id, v_text, v_b1, v_b2);
  end loop;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), case when p_id is null then 'Added a carousel' else 'Edited a carousel' end, format('%s (%s cards)', v_name, v_n));
  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'version', v_row.version);
end $$;

create function public.set_carousel_status(p_id uuid, p_to text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := private.carousel_actor(); v_role text := (select private.my_role()); v_row public.media_carousels;
begin
  if p_to is null or p_to not in ('draft', 'in_review', 'approved', 'retired') then raise exception 'Choose draft, in review, approved or retired' using errcode = '22023'; end if;
  select * into v_row from public.media_carousels where id = p_id and business_id = v_biz for update;
  if not found then raise exception 'Carousel not found' using errcode = '42501'; end if;
  if not ((v_row.status = 'draft' and p_to in ('in_review', 'retired')) or (v_row.status = 'in_review' and p_to in ('approved', 'draft'))
          or (v_row.status = 'approved' and p_to = 'retired') or (v_row.status = 'retired' and p_to = 'draft')) then
    raise exception 'A % carousel cannot become %', replace(v_row.status, '_', ' '), replace(p_to, '_', ' ') using errcode = '22023';
  end if;
  if p_to = 'approved' and v_row.updated_by = auth.uid() and v_role <> 'admin' then raise exception 'Someone else must approve a carousel you added' using errcode = '42501'; end if;
  update public.media_carousels set status = p_to, updated_at = now(),
    approved_by = case when p_to = 'approved' then auth.uid() when p_to = 'draft' then null else approved_by end,
    approved_at = case when p_to = 'approved' then now() when p_to = 'draft' then null else approved_at end
    where id = p_id returning * into v_row;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Moved a carousel to ' || replace(p_to, '_', ' '), v_row.name);
  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'version', v_row.version);
end $$;

-- Only a retired carousel that no message uses can be removed; its cards go with it (the pictures stay in the picture shelf).
create function public.delete_carousel(p_id uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := private.carousel_actor(); v_row public.media_carousels;
begin
  select * into v_row from public.media_carousels where id = p_id and business_id = v_biz for update;
  if not found then raise exception 'Carousel not found' using errcode = '42501'; end if;
  if v_row.status <> 'retired' then raise exception 'Retire the carousel first, then remove it' using errcode = '22023'; end if;
  if exists (select 1 from public.message_templates t where t.carousel_id = p_id) then raise exception 'A message still carries this carousel. Take the carousel off the message first' using errcode = '22023'; end if;
  delete from public.media_carousels where id = p_id;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Removed a carousel', v_row.name);
end $$;

-- Puts one carousel on a WhatsApp library message, or (null) takes it off. The message goes back to draft because its content changed, and must be approved again.
create function public.link_message_carousel(p_template uuid, p_carousel uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := private.carousel_actor(); t public.message_templates; k public.media_carousels;
begin
  select * into t from public.message_templates where id = p_template and business_id = v_biz for update;
  if not found then raise exception 'Message not found' using errcode = '42501'; end if;
  if t.channel <> 'whatsapp' then raise exception 'Only a WhatsApp message can carry a carousel' using errcode = '22023'; end if;
  if p_carousel is not null then
    select * into k from public.media_carousels where id = p_carousel and business_id = v_biz;
    if not found then raise exception 'Carousel not found' using errcode = '22023'; end if;
    if k.status = 'retired' then raise exception 'A retired carousel cannot be used' using errcode = '22023'; end if;
    if t.video_id is not null then raise exception 'This message carries a video. Take the video off first: a message carries a video or a carousel, not both' using errcode = '22023'; end if;
  end if;
  if t.carousel_id is not distinct from p_carousel then return jsonb_build_object('id', t.id, 'status', t.status, 'version', t.version); end if;
  update public.message_templates set carousel_id = p_carousel, status = 'draft', approved_by = null, approved_at = null, version = version + 1, updated_by = auth.uid(), updated_at = now()
    where id = p_template returning * into t;
  insert into public.audit_events (business_id, actor_id, action, target)
    values (v_biz, auth.uid(), case when p_carousel is null then 'Took a carousel off a message' else 'Put a carousel on a message' end,
            format('%s, %s, %s%s', t.stage, t.name, t.language, case when k.name is not null then ', ' || k.name else '' end));
  return jsonb_build_object('id', t.id, 'status', t.status, 'version', t.version);
end $$;

-- A message carries a video or a carousel, never both: the video link now says so in plain words.
create or replace function public.link_message_video(p_template uuid, p_video uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := private.video_actor(); t public.message_templates; v public.media_videos;
begin
  select * into t from public.message_templates where id = p_template and business_id = v_biz for update;
  if not found then raise exception 'Message not found' using errcode = '42501'; end if;
  if t.channel <> 'whatsapp' then raise exception 'Only a WhatsApp message can carry a video' using errcode = '22023'; end if;
  if p_video is not null then
    select * into v from public.media_videos where id = p_video and business_id = v_biz;
    if not found then raise exception 'Video not found' using errcode = '22023'; end if;
    if v.status = 'retired' then raise exception 'A retired video cannot be used' using errcode = '22023'; end if;
    if t.carousel_id is not null then raise exception 'This message carries a carousel. Take the carousel off first: a message carries a video or a carousel, not both' using errcode = '22023'; end if;
  end if;
  if t.video_id is not distinct from p_video then return jsonb_build_object('id', t.id, 'status', t.status, 'version', t.version); end if;
  update public.message_templates set video_id = p_video, status = 'draft', approved_by = null, approved_at = null, version = version + 1, updated_by = auth.uid(), updated_at = now()
    where id = p_template returning * into t;
  insert into public.audit_events (business_id, actor_id, action, target)
    values (v_biz, auth.uid(), case when p_video is null then 'Took a video off a message' else 'Put a video on a message' end,
            format('%s, %s, %s%s', t.stage, t.name, t.language, case when v.name is not null then ', ' || v.name else '' end));
  return jsonb_build_object('id', t.id, 'status', t.status, 'version', t.version);
end $$;

revoke execute on function private.carousel_actor(), private.image_info(bytea) from public, anon, authenticated;
revoke execute on function public.add_image(text, text, bytea), public.delete_image(uuid), public.image_preview(uuid), public.save_carousel(uuid, int, text, uuid, jsonb),
  public.set_carousel_status(uuid, text), public.delete_carousel(uuid), public.link_message_carousel(uuid, uuid) from public, anon, authenticated;
grant execute on function public.add_image(text, text, bytea), public.delete_image(uuid), public.image_preview(uuid), public.save_carousel(uuid, int, text, uuid, jsonb),
  public.set_carousel_status(uuid, text), public.delete_carousel(uuid), public.link_message_carousel(uuid, uuid) to authenticated;

-- ── Timeline WhatsApp steps: a message that carries a carousel needs an approved one, or the step is skipped; and it is never really sent yet ──
create or replace function public.flow_tick(p_limit int default 100) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  b record; l record; s record; v_want text; v_plan int; v_now timestamptz := clock_timestamp(); v_note text;
  v_planned int := 0; v_cancelled int := 0; v_done int := 0; v_held int := 0; v_skipped int := 0; n int; v_t record; v_first text; v_course text; v_real boolean;
  v_has_video boolean; v_vid_id uuid; v_vid_name text; v_vid_ok boolean;
  v_has_car boolean; v_car_name text; v_car_ok boolean; v_car_n int;
begin
  if not pg_try_advisory_xact_lock(7340101) then return null; end if;   -- another pass is running: this one does nothing
  p_limit := greatest(1, least(coalesce(p_limit, 100), 500));

  for b in select id, demo_speed, call_window_start, call_window_end, flow_enabled_at from public.businesses where flow_enabled_at is not null and status = 'active' loop
    for l in
      select ll.id, ll.stage, ll.taken_over_by, ll.opted_out_at, fs.stage as cur, fs.plan_no, (fs.lead_id is not null) as has_state
      from public.leads ll left join public.lead_flow_state fs on fs.lead_id = ll.id
      where ll.business_id = b.id and ll.merged_into is null and ll.deleted_at is null and ll.created_at >= b.flow_enabled_at
        and (fs.lead_id is null or fs.stage is distinct from (case when ll.taken_over_by is not null or ll.opted_out_at is not null then null else private.flow_stage_of(ll.stage) end))
      order by ll.created_at limit p_limit
    loop
      v_want := case when l.taken_over_by is not null or l.opted_out_at is not null then null else private.flow_stage_of(l.stage) end;
      v_note := case when l.opted_out_at is not null then 'The lead asked not to be contacted' when l.taken_over_by is not null then 'A person took over' when v_want is null then 'The lead was closed or moved to Nurture' else 'The lead moved to another stage' end;
      if l.has_state then
        update public.lead_flow_steps set status = 'cancelled', note = v_note where lead_id = l.id and status in ('waiting', 'held');
        get diagnostics n = row_count; v_cancelled := v_cancelled + n;
        v_plan := l.plan_no + 1;
        update public.lead_flow_state set stage = v_want, plan_no = v_plan, updated_at = now() where lead_id = l.id;
      else
        v_plan := 1;
        insert into public.lead_flow_state (lead_id, business_id, stage, plan_no) values (l.id, b.id, v_want, v_plan);
      end if;
      if v_want is not null then
        v_planned := v_planned + private.flow_plan(l.id, b.id, v_want, v_plan, v_now, b.demo_speed, b.call_window_start, b.call_window_end);
      end if;
    end loop;
  end loop;

  for s in
    select st.id, st.business_id, st.lead_id, st.stage, st.day, st.channel, st.label, ll.stage as lead_stage, ll.taken_over_by, ll.opted_out_at, ll.email, ll.phone_e164,
           ll.email_opted_out_at, ll.customer_name, ll.language, ll.course_id, co.name as course_name,
           ll.merged_into, ll.deleted_at, bz.demo_speed, bz.call_window_start, bz.call_window_end
    from public.lead_flow_steps st
    join public.businesses bz on bz.id = st.business_id and bz.flow_enabled_at is not null and bz.status = 'active'
    join public.leads ll on ll.id = st.lead_id
    left join public.courses co on co.id = ll.course_id
    where st.status in ('waiting', 'held') and st.due_at <= v_now
    order by st.due_at, st.id limit p_limit for update of st skip locked
  loop
    -- A WhatsApp step whose approved library message carries a video: find the video (same lookup as the message itself: stage, name, language, course).
    v_has_video := false; v_vid_id := null; v_vid_name := null; v_vid_ok := false; v_has_car := false; v_car_name := null; v_car_ok := false; v_car_n := 0;
    if s.channel = 'whatsapp' then
      select t.video_id is not null, t.video_id, v.name, coalesce(v.status = 'approved', false) into v_has_video, v_vid_id, v_vid_name, v_vid_ok
        from public.message_templates t left join public.media_videos v on v.id = t.video_id
        where t.business_id = s.business_id and t.channel = 'whatsapp' and t.status = 'approved' and t.stage = s.stage and lower(t.name) = lower(s.label)
          and t.language = coalesce(nullif(s.language, ''), 'en') and (t.course_id is null or t.course_id = s.course_id)
        order by (t.course_id is not null) desc, t.approved_at desc nulls last, t.id limit 1;
      v_has_video := coalesce(v_has_video, false); v_vid_ok := coalesce(v_vid_ok, false);
      -- The same lookup for a carousel (a message carries a video or a carousel, never both).
      select t.carousel_id is not null, k.name, coalesce(k.status = 'approved', false), coalesce((select count(*)::int from public.media_carousel_cards cc where cc.carousel_id = k.id), 0)
        into v_has_car, v_car_name, v_car_ok, v_car_n
        from public.message_templates t left join public.media_carousels k on k.id = t.carousel_id
        where t.business_id = s.business_id and t.channel = 'whatsapp' and t.status = 'approved' and t.stage = s.stage and lower(t.name) = lower(s.label)
          and t.language = coalesce(nullif(s.language, ''), 'en') and (t.course_id is null or t.course_id = s.course_id)
        order by (t.course_id is not null) desc, t.approved_at desc nulls last, t.id limit 1;
      v_has_car := coalesce(v_has_car, false); v_car_ok := coalesce(v_car_ok, false);
    end if;
    if s.merged_into is not null or s.deleted_at is not null then
      update public.lead_flow_steps set status = 'cancelled', note = 'The lead was merged or deleted' where id = s.id; v_cancelled := v_cancelled + 1;
    elsif s.opted_out_at is not null then
      update public.lead_flow_steps set status = 'cancelled', note = 'The lead asked not to be contacted' where id = s.id; v_cancelled := v_cancelled + 1;
    elsif s.taken_over_by is not null then
      update public.lead_flow_steps set status = 'cancelled', note = 'A person took over' where id = s.id; v_cancelled := v_cancelled + 1;
    elsif private.flow_stage_of(s.lead_stage) is distinct from s.stage then
      update public.lead_flow_steps set status = 'cancelled', note = 'The lead moved to another stage' where id = s.id; v_cancelled := v_cancelled + 1;
    elsif s.channel = 'email' and (s.email is null or btrim(s.email) = '') then
      update public.lead_flow_steps set status = 'skipped', note = 'No email address on this lead', done_at = v_now where id = s.id; v_skipped := v_skipped + 1;
    elsif s.channel = 'email' and s.email_opted_out_at is not null then
      update public.lead_flow_steps set status = 'skipped', note = 'The lead unsubscribed from email', done_at = v_now where id = s.id; v_skipped := v_skipped + 1;
    elsif s.channel in ('whatsapp', 'ai_call') and not s.demo_speed
          and private.flow_window_open(v_now, s.call_window_start, s.call_window_end) > v_now then
      update public.lead_flow_steps set status = 'held', note = 'Waiting for the calling hours', due_at = private.flow_window_open(v_now, s.call_window_start, s.call_window_end) where id = s.id;
      v_held := v_held + 1;
    elsif s.channel = 'whatsapp' and v_has_video and not v_vid_ok then
      -- The message needs a video and none is approved: nothing goes out (never the message without its video).
      update public.lead_flow_steps set status = 'skipped', done_at = v_now,
        note = 'No approved video is ready for this step (the video "' || coalesce(v_vid_name, 'unknown') || '" is not approved)' where id = s.id;
      v_skipped := v_skipped + 1;
    elsif s.channel = 'whatsapp' and v_has_car and not v_car_ok then
      -- The message needs a carousel and none is approved: nothing goes out (never the intro without its cards).
      update public.lead_flow_steps set status = 'skipped', done_at = v_now,
        note = 'No approved carousel is ready for this step (the carousel "' || coalesce(v_car_name, 'unknown') || '" is not approved)' where id = s.id;
      v_skipped := v_skipped + 1;
    elsif s.channel = 'email' then
      -- Only an APPROVED email (same stage, same name as the step, the lead's language, for this course or for every course) can be used. Nothing is sent: the text is written down as simulated.
      select t.id, t.subject, t.parts ->> 0 as body into v_t from public.message_templates t
        where t.business_id = s.business_id and t.channel = 'email' and t.status = 'approved' and t.stage = s.stage and lower(t.name) = lower(s.label)
          and t.language = coalesce(nullif(s.language, ''), 'en') and (t.course_id is null or t.course_id = s.course_id)
        order by (t.course_id is not null) desc, t.approved_at desc nulls last, t.id limit 1;
      if v_t.id is null then
        update public.lead_flow_steps set status = 'skipped', done_at = v_now,
          note = 'No approved ' || case coalesce(nullif(s.language, ''), 'en') when 'hi' then 'Hindi' when 'mr' then 'Marathi' else 'English' end || ' email is written for this step' where id = s.id;
        v_skipped := v_skipped + 1;
      else
        v_first := coalesce(nullif(split_part(btrim(s.customer_name), ' ', 1), ''), 'there'); v_course := coalesce(s.course_name, 'your course');
        -- Real only when the address is on the admin's test list and email sending is on; the worker then sends it (footer and unsubscribe link added at send time).
        v_real := private.email_sending_open(s.business_id, s.email);
        insert into public.lead_emails (business_id, lead_id, step_id, template_id, language, subject, body, simulated, status, next_try_at)
          values (s.business_id, s.lead_id, s.id, v_t.id, coalesce(nullif(s.language, ''), 'en'),
                  replace(replace(v_t.subject, '{first_name}', v_first), '{course}', v_course), replace(replace(v_t.body, '{first_name}', v_first), '{course}', v_course),
                  not v_real, case when v_real then 'queued' else 'simulated' end, case when v_real then v_now end);
        if v_real then
          update public.lead_flow_steps set status = 'done', done_at = v_now, simulated = false, note = 'Queued to send to a test address' where id = s.id;
          insert into public.timeline_events (business_id, lead_id, kind, actor_name, title)
            values (s.business_id, s.lead_id, 'automation', 'Automation', format('Email, %s (Day %s), to a test address', s.label, s.day));
          update public.leads set last_activity_at = v_now where id = s.lead_id;
        else
          update public.lead_flow_steps set status = 'done', done_at = v_now, simulated = true, note = 'Simulated: this email would go out now, with an unsubscribe link' where id = s.id;
          insert into public.timeline_events (business_id, lead_id, kind, actor_name, title)
            values (s.business_id, s.lead_id, 'automation', 'Automation (simulated)', format('Simulated email, %s (Day %s)', s.label, s.day));
        end if;
        v_done := v_done + 1;
      end if;
    elsif s.channel = 'whatsapp' and not v_has_car and private.sending_open(s.business_id, s.phone_e164) then   -- a message with a carousel is never really sent yet: it stays simulated
      -- Real sending, only to a number on the admin's test list, and only with an APPROVED library message that is linked to a template Meta approved
      -- (same stage, same name as the step, the lead's language, for this course or for every course). Without one, the step is simulated as before.
      select t.id, t.parts ->> 0 as body, k.provider_name into v_t from public.message_templates t
        join public.whatsapp_template_links k on k.template_id = t.id and k.provider_status = 'approved' and k.template_version = t.version
        where t.business_id = s.business_id and t.channel = 'whatsapp' and t.status = 'approved' and t.stage = s.stage and lower(t.name) = lower(s.label)
          and t.language = coalesce(nullif(s.language, ''), 'en') and (t.course_id is null or t.course_id = s.course_id)
        order by (t.course_id is not null) desc, t.approved_at desc nulls last, t.id limit 1;
      if v_t.id is null then
        update public.lead_flow_steps set status = 'done', done_at = v_now, simulated = true, note = 'Simulated: no approved WhatsApp template is linked for this step' where id = s.id;
        insert into public.timeline_events (business_id, lead_id, kind, actor_name, title)
          values (s.business_id, s.lead_id, 'automation', 'Automation (simulated)', format('Simulated WhatsApp, %s (Day %s)', s.label, s.day));
      else
        v_first := coalesce(nullif(split_part(btrim(s.customer_name), ' ', 1), ''), 'there'); v_course := coalesce(s.course_name, 'your course');
        insert into public.messages (business_id, lead_id, direction, template, body, sender, status, next_try_at, meta, at)
          values (s.business_id, s.lead_id, 'out', v_t.provider_name, replace(replace(v_t.body, '{first_name}', v_first), '{course}', v_course), 'automation', 'queued', v_now,
                  jsonb_build_object('wa_template', v_t.provider_name, 'wa_lang', coalesce(nullif(s.language, ''), 'en'), 'wa_params', jsonb_build_array(v_first, v_course), 'step_id', s.id)
                  || case when v_has_video then jsonb_build_object('wa_video', v_vid_id) else '{}'::jsonb end, v_now);
        update public.leads set last_activity_at = v_now where id = s.lead_id;
        update public.lead_flow_steps set status = 'done', done_at = v_now, simulated = false, note = 'Queued to send to a test number' where id = s.id;
        insert into public.timeline_events (business_id, lead_id, kind, actor_name, title)
          values (s.business_id, s.lead_id, 'automation', 'Automation', format('WhatsApp, %s (Day %s), to a test number', s.label, s.day));
      end if;
      v_done := v_done + 1;
    else
      update public.lead_flow_steps set status = 'done', done_at = v_now, simulated = true,
        note = case s.channel when 'whatsapp' then 'Simulated: a WhatsApp message' || case when v_has_video then ' with the video "' || v_vid_name || '"' when v_has_car then ' with the carousel "' || v_car_name || '" (' || v_car_n || ' cards)' else '' end || ' would go out now' when 'ai_call' then 'Simulated: an AI call would be queued now'
                              else 'Simulated: an email would go out now' end
        where id = s.id;
      insert into public.timeline_events (business_id, lead_id, kind, actor_name, title)
        values (s.business_id, s.lead_id, 'automation', 'Automation (simulated)',
                format('Simulated %s, %s (Day %s)', case s.channel when 'whatsapp' then 'WhatsApp' when 'ai_call' then 'AI call' else 'email' end, s.label, s.day));
      v_done := v_done + 1;
    end if;
  end loop;
  return jsonb_build_object('planned', v_planned, 'done', v_done, 'held', v_held, 'skipped', v_skipped, 'cancelled', v_cancelled);
end $$;
