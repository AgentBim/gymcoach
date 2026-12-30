select run_test.ok((select count(*) from public.messages where athlete_id in (run_test.id(12),run_test.id(13))) = 2,
  'one system message per accepted athlete');
select run_test.ok((select count(*) from chalkup_runs.previews where result is not null) = 3,
  'stale transaction did not consume its preview');
select run_test.ok(not exists (select 1 from chalkup_runs.runs a join chalkup_runs.runs b
  on a.athlete_id = b.athlete_id and a.id < b.id
  where daterange(a.covers_from, chalkup_runs.last_day(a) + 1) && daterange(b.covers_from, chalkup_runs.last_day(b) + 1)),
  'no overlapping run coverage');
select 'PASS concurrent group and retry';
