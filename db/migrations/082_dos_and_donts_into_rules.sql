-- Do's and Don'ts stops being its own document. Each workspace's lines become
-- ordinary business rules in one "Handover rules" text source, so the customer
-- agent reasons over a single set of business rules. The lines are kept word
-- for word (bullets and numbering removed) and marked checked, as an owner
-- wrote them; no model call is needed. Then the column is dropped.
do $$
declare
  s record;
  source_id uuid;
  lines text[];
begin
  if not exists (select 1 from information_schema.columns
                 where table_name = 'selfserve_settings' and column_name = 'dos_and_donts') then
    return;
  end if;
  for s in execute 'select client_id, dos_and_donts from selfserve_settings where btrim(dos_and_donts) <> '''' for update' loop
    select array_agg(line order by ord) into lines
    from (
      select ord, btrim(regexp_replace(raw, '^\s*(?:[-*•]|\d+[.)])\s*', '')) line
      from regexp_split_to_table(replace(s.dos_and_donts, E'\r', ''), E'\n') with ordinality t(raw, ord)
    ) cleaned
    where line <> '';
    if coalesce(array_length(lines, 1), 0) = 0 then
      continue;
    end if;
    source_id := gen_random_uuid();
    insert into selfserve_sources(id, client_id, type, label, status, raw_text, extracted_text, segments)
    values (source_id, s.client_id, 'text', 'Handover rules', 'ready',
            array_to_string(lines, E'\n'), array_to_string(lines, E'\n'),
            jsonb_build_array(jsonb_build_object('ref', 'your text', 'text', array_to_string(lines, E'\n'))));
    insert into selfserve_rules(client_id, source_id, text, ref, topic, position, checked, evidence)
    select s.client_id, source_id, line, 'your text', 'handover', ord - 1, true, line
    from unnest(lines) with ordinality u(line, ord);
    update selfserve_settings set version = version + 1, rules_revision = rules_revision + 1, updated_at = now()
    where client_id = s.client_id;
  end loop;
  alter table selfserve_settings drop column dos_and_donts;
end $$;
