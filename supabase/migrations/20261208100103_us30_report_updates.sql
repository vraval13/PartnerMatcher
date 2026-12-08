begin;

-- The inbox reads the outcome directly from the report that the admin resolved.
-- Evidence, notes, and reviewer identity remain restricted to the admin workflow.
grant select (id, reason, status, created_at, reviewed_at)
  on public.user_reports to authenticated;

create policy "Reporters can read their resolved outcomes"
  on public.user_reports for select to authenticated
  using (
    reporter_id = (select auth.uid())
    and status in ('reviewed', 'dismissed')
    and reviewed_at is not null
  );

create index idx_user_reports_reporter_reviewed
  on public.user_reports (reporter_id, reviewed_at desc, id desc)
  where status in ('reviewed', 'dismissed') and reviewed_at is not null;

commit;
