-- Handover situations move into the business rules as a Do's and Don'ts
-- document. A question the rules do not cover still hands over silently; the
-- document holds the deliberate "always hand over" and "never say" lines.
--
-- Each workspace's enabled handover presets and custom situations are written
-- into its document once, so owners keep the behaviour they chose, then the
-- old structured handover settings and their pending interpretation jobs are
-- deleted.
alter table selfserve_settings add column if not exists dos_and_donts text not null default ''
  check (length(dos_and_donts) <= 10000);

do $$
begin
  if exists (select 1 from information_schema.columns
             where table_name = 'selfserve_settings' and column_name = 'handovers') then
    update selfserve_settings s set dos_and_donts = coalesce((
      select string_agg(line, E'\n' order by ord)
      from (
        select 1 ord, '- Always hand over complaints and unhappy customers.' line
          where coalesce((s.handovers #>> '{presets,complaint,enabled}')::boolean, false)
        union all select 2, '- Always hand over when a customer asks for the owner, a manager or a staff member.'
          where coalesce((s.handovers #>> '{presets,asks_for_person,enabled}')::boolean, false)
        union all select 3, '- Always hand over refund requests, payment actions and deposit disputes.'
          where coalesce((s.handovers #>> '{presets,money,enabled}')::boolean, false)
        union all select 4, '- Always hand over serious allergy or food-safety questions.'
          where coalesce((s.handovers #>> '{presets,allergy,enabled}')::boolean, false)
        union all select 5, '- Always hand over bookings for more than '
            || coalesce(s.handovers #>> '{presets,large_group,params,min_group_size}', '10') || ' people.'
          where coalesce((s.handovers #>> '{presets,large_group,enabled}')::boolean, false)
        union all select 6, '- Always hand over private events, buyouts, partnerships, media and influencer requests.'
          where coalesce((s.handovers #>> '{presets,events,enabled}')::boolean, false)
        union all select 100 + c.ord::int, '- Always hand over: ' || left(c.item->>'text', 500)
          from jsonb_array_elements(case when jsonb_typeof(s.handovers->'custom') = 'array'
                                         then s.handovers->'custom' else '[]'::jsonb end)
               with ordinality c(item, ord)
          where coalesce(c.item->>'text', '') <> ''
      ) lines
    ), '')
    where s.dos_and_donts = '';
    alter table selfserve_settings drop column handovers;
  end if;
end $$;

delete from selfserve_jobs where kind = 'handovers';
