# Operational Database Setup

This guide applies to the `operational-v1` school, apartment, and assignment masters. Legacy SQL files `01` through `05` are not required for this load and must not be used to replace the operational tables.

Current completion status and pending work are tracked in [`docs/operations/OPERATION_PLAN.md`](../docs/operations/OPERATION_PLAN.md). Update that checklist after each migration or production ETL run.

SQL `27_create_apartment_identity_and_transactions.sql` adds the private persistent
apartment entity/crosswalk and MOLIT transaction contract. It is additive and its
monthly schedule starts disabled. Apply it only with
[`APARTMENT_TRANSACTION_ETL_PLAN.md`](../docs/operations/APARTMENT_TRANSACTION_ETL_PLAN.md):
backfill entities first, resolve conflicts, and do not enable public summaries until
the deterministic linkage gate reaches 95%.

## 1. Prepare Supabase

Create or select the target Supabase project, then rotate and store fresh keys in `.env`:

```env
VITE_SUPABASE_URL=https://<project-ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<anon-key>
SUPABASE_URL=https://<project-ref>.supabase.co
SUPABASE_SERVICE_KEY=<service-role-key>
```

Never place the service-role key in frontend variables or source files. Confirm DNS and credentials before applying SQL:

```bash
python etl/check_supabase_schema.py
```

It is expected to report unavailable tables before the migration, but the project host itself must resolve.

## 2. Build and Audit Locally

Run from `pjt_250826/elementary-v2/`:

```bash
python etl/build_apartment_master_v1.py
python etl/build_operational_masters.py
python etl/audit_operational_backend.py
python etl/upload_operational_masters.py
```

The audit must report `status=pass`. The uploader defaults to dry-run and validates seven load tables before any remote write.

## 3. Apply the Migration

For a fresh database, run `sql/06_create_operational_master_tables.sql`. It is non-destructive and creates eight tables, PostGIS location triggers, indexes, foreign keys, and RLS policies.

For a database where `06` was already applied, run these incremental migrations in order:

```text
sql/07_add_school_grade_statistics.sql
sql/10_finalize_frontend_data_contract.sql
```

Migration `07` adds 1st-6th grade students, classes, students per class, statistics year, and indexed region fields. Migration `10` adds detailed K-apt parking/rental fields, 0-100 ratio constraints, search and viewport indexes, and limits anonymous reads to `school_master` and `school_apartment_serving`. It is idempotent and may be re-run when its incremental guards change. Migration `08` is only an idempotent fallback for databases that do not yet have the serving table.

Apply `sql/09_create_serving_refresh_function.sql` for recurring production loads. It creates a service-role-only function that rebuilds serving rows inside one database transaction after normalized masters are updated.

After SQL `09` has been tested, apply `sql/11_create_recurring_etl_contract.sql`. It creates a private 50 MB-per-object Storage bucket, immutable source metadata, transient unlogged staging rows, and a service-role-only cleanup function. Source metadata defaults to the 45-day retention configured in `etl/recurring_etl_manifest.json`; expired Storage objects are removed by the later scheduled-cleanup step.

Apply `sql/12_create_etl_monitoring_dashboard.sql` to add authenticated administrator access, source schedules, regional/domain scopes, and run checks. Register an Auth user in `etl_admin_users` before opening `/admin/etl`; no service-role key is used by the browser.

Public read policies apply only to the two frontend tables. Normalized apartment masters, assignment links, history, and `etl_runs` remain service-role-only.

SQL `14_create_academy_proximity_serving.sql` is an optional academy-domain migration and must be applied only after reviewing the academy product contract. It adds privacy-minimized address markers, apartment origin points and summaries, plus the anonymous `nearby_academy_addresses` RPC. It does not expose raw academy addresses or institution names and does not materialize the one-million-row apartment/address candidate.

After applying SQL `14`, validate and upload only the three approved serving snapshots:

```bash
python etl/upload_academy_proximity.py
python etl/upload_academy_proximity.py --remote-check
python etl/upload_academy_proximity.py --apply
```

The first command validates local keys, JSON fields, and profile row counts. The second performs a read-only schema/count preflight. The final command upserts in foreign-key order, verifies exact remote counts, and calls `nearby_academy_addresses` with the anonymous key. Never upload `apartment_academy_proximity_20260920.csv`; the million-row link candidate was explicitly rejected.

### Migration 16: region registry contract

`sql/16_create_region_registry_contract.sql` is required before any nationwide expansion wave and is generated from `etl/region_registry.json` by `etl/export_region_registry_sql.py`. Never hand-edit it; change the registry and regenerate, which the `etl.tests.test_region_registry_sql` drift test enforces.

It replaces migration 06's literal `region IN ('서울특별시', '경기도', '인천광역시')` checks with a private `region_registry` table and foreign keys from `apartment_complex_master`, `apartment_assignment_units`, and `school_master`. Promoting a region then becomes `UPDATE region_registry SET is_production = TRUE`, not another schema migration. `school_master.region` gains validation it never had. The table is service-role only, so the anonymous contract stays at `school_master` and `school_apartment_serving`.

The migration is transactional and re-runnable. All 17 regions are seeded, but only the three capital regions start with `is_production = TRUE`, so applying it changes no current behavior.

Verify after applying with the read-only checker, which needs no SQL editor:

```bash
python etl/verify_region_registry_contract.py
```

It confirms the seeded regions, the production flags, the registry version, anonymous refusal on `region_registry` alongside working anonymous reads of the two public tables, the schedule scopes, that every region-backed table holds only production regions, and the three foreign keys, which it proves by asking PostgREST to embed `region_registry`. Applied on 2026-09-21: 14/14 checks passed.

For constraint metadata in the SQL editor:

```sql
-- 17 regions seeded, 3 in production
SELECT COUNT(*) AS regions, COUNT(*) FILTER (WHERE is_production) AS production FROM region_registry;

-- the three foreign keys exist and are validated
SELECT conrelid::regclass AS table_name, conname, convalidated
FROM pg_constraint
WHERE confrelid = 'region_registry'::regclass
ORDER BY 1;

-- the old literal checks are gone
SELECT conname FROM pg_constraint
WHERE conname IN ('apartment_complex_region_check', 'apartment_assignment_region_check');

-- address resolution, including pre-rename prefixes
SELECT region_from_address('강원도 춘천시 중앙로 1') AS gangwon,
       region_from_address('경기도 광주시 경안로 7') AS gyeonggi_gwangju;

-- schedules follow the production regions
SELECT schedule_id, scope_regions FROM etl_schedules ORDER BY schedule_id;
```

Expected: 17 and 3; three `convalidated = true` rows; no rows for the old checks; `강원특별자치도` and `경기도`; every schedule carrying the same three production regions.

Anonymous access must stay blocked. With the anon key, `select * from region_registry` returns no rows and no data, while `school_master` and `school_apartment_serving` still read normally.

### Migration 17: staging retention and capacity measurement

`sql/17_fix_staging_retention.sql` fixes a defect that made `etl_staging_rows` grow to 3.3M rows and 3.1 GB, 95% of the database, while the operational tables stayed small.

`cleanup_recurring_etl` deleted by `staged_at`, which has no index, so once the table grew the delete scanned every row and was cancelled by the statement timeout. Nothing was reclaimed and each run added about 92,000 more rows. The rewrite deletes per run through the primary key and bounds the work per call, so a call cannot time out; repeat it until it reports zero. The migration also adds `etl_staging_depth()` and `public_table_sizes()` so the capacity gate can be measured instead of estimated.

Apply, then drain and reclaim:

```sql
-- 1. apply sql/17_fix_staging_retention.sql

-- 2. reclaim the space. DELETE alone will not: it leaves dead tuples and the
--    file stays large until VACUUM FULL, while TRUNCATE returns the space at
--    once. Staging is transient by design and holds only finished runs.
TRUNCATE TABLE etl_staging_rows;

-- 3. confirm
SELECT * FROM public_table_sizes() LIMIT 10;
SELECT * FROM etl_staging_depth();
```

Then check the budget from the command line:

```bash
python etl/check_capacity.py
```

It prints per-table sizes, the share of the plan limit, and fails when the total is over the 70% budget. Run it before every expansion wave.

## 4. Load and Verify

After `check_supabase_schema.py` confirms all tables are available, run:

```bash
python etl/upload_operational_masters.py --apply
python etl/check_supabase_schema.py
```

The loader records the run in `etl_runs`, uploads in foreign-key order, and compares each remote count with the local snapshot. A count mismatch stops the run because it indicates stale rows; do not delete or truncate tables manually without a reviewed reconciliation plan.

For the incremental frontend transition, upload only the changed tables:

```bash
python etl/upload_operational_masters.py --apply \
  --table apartment_complex_master \
  --table school_apartment_serving
```

For recurring source-to-Supabase operation, load the normalized master tables and rebuild serving data in the database instead of uploading the local serving snapshot:

```bash
python etl/upload_operational_masters.py --apply --refresh-serving \
  --table school_master \
  --table apartment_complex_master \
  --table apartment_assignment_units \
  --table apartment_assignment_schools
```

The local serving JSON remains useful for initial bootstrap, audit comparison, and disaster recovery.

For a recurring run, validate the manifest and audited outputs first, then apply:

```bash
python etl/run_recurring_etl.py
python etl/run_recurring_etl.py --apply
```

Add `--build` after collecting newer source files. Successful runs archive the configured sources, stage six normalized datasets, verify exact remote counts, rebuild Serving, remove staging rows, and complete the `etl_runs` record. Failed runs retain staging for diagnosis and mark snapshots rejected.

## 22: public data freshness (2026-10-04)

`sql/22_public_data_freshness.sql` adds `public_data_freshness()`, a SECURITY DEFINER function
granted to anon that returns each refreshed source's name, as-of date and load time - nothing
else from the private ETL tables. The school and apartment detail screens show the dates under
their content. The frontend treats a missing function as "no date", so the app can ship first.
Apply in the SQL editor, then check with the anon key:
`POST /rest/v1/rpc/public_data_freshness` returns three rows.

## 23: care serving (2026-10-04)

`sql/23_create_care_serving.sql` adds two public tables, `school_care_statistics`
(Schoolinfo apiType=59) and `care_centers` (다함께돌봄 center list), and the
`nearby_care_centers(lat, lng, radius)` function. It needs `14` (it reuses
`set_academy_proximity_location()`) and is independent of `22`. Apply in the SQL
editor, then load and verify:

```bash
python etl/collect_care_data.py            # dry run: snapshots under etl/runtime/care/
python etl/collect_care_data.py --apply    # upsert, drop older snapshots, anon read + RPC check
```

The loader refuses to shrink either table by more than 20% in one run. Run it
monthly; the school disclosure changes yearly, the center list whenever centers edit it.

## 24: curriculum likes (2026-10-05) — 적용 보류

**적용하지 않는다(2026-10-06).** 이 기능의 화면은 삭제됐고, 참여 기능은 개편 계획 P3·P4의 로그인·Poll 설계로 다시 정한다.
파일은 개편 감사(Audit 2 §10)에 따라 보존한다.

`sql/24_create_curriculum_likes.sql` adds `curriculum_refs` (private; the keys a like may
point at, with each card's age band, region and domain), `curriculum_likes` (one row per
anonymous voter per target, readable only by that voter) and two public functions,
`curriculum_like_counts(keys)` and `curriculum_item_ranking(age, region, domain, days)`.
Independent of `22`/`23`. Before likes work in production:

1. Apply the file in the SQL editor.
2. Supabase dashboard → Authentication → enable **anonymous sign-ins**.
3. Cloudflare Turnstile: create a site, put the site key in Vercel as
   `VITE_TURNSTILE_SITE_KEY` (public), and the secret in Supabase → Authentication →
   Attack Protection → captcha. Turn both on together — a site key with captcha off is
   harmless, captcha on without a site key blocks every new voter.
4. `python etl/upload_curriculum_refs.py` (dry run), then `--apply` after every content change.

## 25: academy ETL schedule (2026-10-06)

`sql/25_add_academy_etl_schedule.sql` widens `etl_schedules.data_domain` to allow `academy`,
adds the monthly `neis-academy` schedule, and lists that source in `public_data_freshness()`.
No table or grant changes on the public serving tables. Apply in the SQL editor before the first
`run_academy_refresh.py --apply`; until then `run_due_etl.py` never sees the academy group as due.

## 26: school day estimates (2026-10-08) — 운영 적용·적재 완료

`sql/26_create_school_day_estimates.sql` adds three public read-only tables for the "초1 하루
예상" card: `school_day_estimates`, `school_day_estimate_weekdays`, `school_care_hours`. Nothing
existing changes. It revokes the default anon/authenticated write grants before granting SELECT.
Impact, checks and rollback: `docs/research/audit2/SCHOOL_DAY_CARD_CONTRACT_20261008.md`.

1. Apply in the SQL editor only after the user approves.
2. As anon: GET returns rows; POST/PATCH/DELETE return 401/403.
3. `python -m etl.load_school_day_estimates` (dry run, 35 / 175 / 60 rows, no violations), then `--apply`.
4. When it is live, add the three tables to `docs/architecture/DATA_CONTRACTS.md` and the git-root `CLAUDE.md` list.

Applied 2026-10-08 by the user in the SQL editor. Anon GET 200; anon POST/PATCH/DELETE `42501` on all
three tables; `--apply` loaded 35 / 175 / 60 rows (snapshot 2026-10-08).

## 30: grade-1 after-school and 맞춤형 courses (2026-10-15) — 운영 적용·적재 완료

`sql/30_create_school_afterschool.sql` adds two public read-only tables for the school detail's
"초1 오후 한눈에" card and the MY planner's course picker: `school_afterschool_summary` (one row per
school: tier, option counts, latest grade-1 end per weekday, `timeline_basis`) and
`school_afterschool_programs` (one row per course section: kind 방과후/맞춤형, grade per section,
`grade_upper`, weekdays, planned times). Nothing existing changes. The frontend renders the card
without courses when the tables are missing (`PGRST205`/`42P01`).

1. Apply in the SQL editor only after the user approves.
2. As anon: GET returns rows; PATCH returns `42501`.
3. `python -m etl.load_school_afterschool --outputs <dirs> --custom-outputs <dir>` (dry run), then
   `--apply`, which refuses while `CONFIRMED = False` in the loader.

Applied 2026-10-15 by the user in the SQL editor. Anon GET 200; anon PATCH `42501` on both tables.
`--apply` loaded Seoul 536 schools / 18,143 rows (A 419, B 45, C 72; 33 schools with no course
table are not published), `review_state = 'auto'`: published before the 30-school review at the
user's decision, with the card saying the values are auto-extracted.

## 27: persistent apartment identity and transactions

`sql/27_create_apartment_identity_and_transactions.sql` is additive and starts its
monthly schedule disabled. Apply it only after the local entity backfill and transaction
quality audits pass. Raw trades, identities, decisions and summaries remain service-role
only; anonymous users can read only approved rows copied to
`apartment_transaction_monthly_serving`.

After applying SQL 27, run the first load without publication:

```bash
python etl/run_apartment_transaction_etl.py --apply --month YYYYMM ...
```

Confirm that the upload report's `raw` and `links` counts equal every source snapshot's
`row_count`, inspect all `conflict` and `review` decisions, and confirm summaries remain
`hold`. Then repeat the same input with `--apply --publish`. Publication is refused below
the 95% deterministic-link gate or when conflicts exist. The serving refresh also raises
and rolls back if an approved summary cannot resolve to exactly one public apartment key.

From an anonymous client, reads of `apartment_entity`, `apartment_source_identity`,
`apartment_identity_decision`, `apartment_transaction_source_snapshot`,
`apartment_transaction_raw`, `apartment_transaction_link`, and
`apartment_transaction_monthly_summary` must be refused. Only
`apartment_transaction_monthly_serving` is an anonymous read contract; anonymous execution
of `refresh_apartment_transaction_monthly_serving()` must also be refused.

Applied 2026-10-11 by the user in the SQL editor. The first production pilot loaded
683 raw rows and 683 links for 2026-08 across 11110, 11680, 28185 and 41135. The
deterministic linkage rate was 668/683 (97.80%) with zero conflicts. After private
count review, 335 monthly summaries were approved and exactly 335 serving rows were
published. Anonymous reads returned 401 for private raw/summary tables and 200 for
the serving table; the monthly schedule remains disabled pending nationwide rollout.

## 28-29: nationwide transaction serving aggregation and timeout fix

Apply `sql/28_fix_transaction_serving_complex_aggregation.sql` after 27. It combines
multiple transaction entities that resolve to the same immutable apartment public key and
recomputes exact medians from the latest private raw snapshot. Apply
`sql/29_optimize_transaction_serving_refresh.sql` next; it adds the publication indexes and
materializes the approved entity-to-key scope once so the nationwide refresh stays within
the Data API statement timeout.

Applied 2026-10-11 by the user. `refresh_apartment_transaction_monthly_serving()` returned
14,624 in 4.27 seconds: 335 rows for 2026-08 and 14,289 for 2026-09. The nine-row difference
from 14,633 approved entity summaries is expected because component entities share one public
complex key. Nationwide 2026-09 quality was 28,027 deterministic links from 29,380 source rows
(95.39%), with zero conflicts and zero held summaries. Operational totals are 30,063 raw rows,
30,063 links and 14,624 public serving rows. Anonymous reads are denied for raw, link and summary
tables and allowed only for the serving table.

## Stop Conditions

- Project hostname does not resolve or keys belong to another project.
- Local backend audit fails.
- Migration reports an existing incompatible column or constraint.
- Anonymous users can read history or ETL-run tables.
- Remote row counts differ from the audited local snapshot.

## 27: social links (2026-10-10) — 운영 적용 대기

`sql/27_create_social_links.sql` adds `social_links`: our own Instagram posts (carousel, reel)
linked to an 어디초 page by its permanent key — learning/guide slug or the ministry `school_id`
(never the school name, so same-name schools stay apart). Anonymous visitors read visible rows;
only accounts in `etl_admin_users` write, through `is_etl_admin()` (SQL 12). The admin page is
`/admin/social`. The frontend fails open: before this runs, pages show no card and the admin page
says the table is missing, so the code can ship first.

1. Apply in the SQL editor after the user approves. Run after 12.
2. As anon: `GET /rest/v1/social_links?select=*` → 200 `[]`; `POST` → 401/42501.
3. Signed in as an ETL admin at `/admin/social`: add one link, hide it, confirm the anon GET no
   longer returns it, delete it.
4. When it is live, add `social_links` to `docs/architecture/DATA_CONTRACTS.md` and the git-root
   `CLAUDE.md` list.

Rollback: `DROP TABLE social_links;` — nothing else references it.

## 33: 학교앞마당 (frontyard) and server-saved timetables (2026-10-21) — 초안, 운영 미적용

`sql/33_create_frontyard.sql` adds three separate kinds of data: the provider master and
provider programs (public only when published), private parent timetables (owner only, never
promoted to provider data), and public posts split by 말머리 — `offer` [모집해요] waits for
admin approval, `seek` [찾아요] publishes at once and hides itself after three reports, `notice`
[어디초 소식] is admin only and shown to many schools from one row by `scope`. Browsers get
SELECT only; every write goes through a SECURITY DEFINER function that checks who may write
which 말머리, blocks contact details in public text and rate-limits. Plan and decisions:
`docs/product/FRONTYARD_PLAN.md`.

This is the first migration browsers write through, and the first that needs an auth session
for ordinary visitors. Before applying:

1. Supabase Auth: turn on Anonymous sign-ins and the captcha (Turnstile) — user action.
2. With an anonymous session (role `authenticated`), confirm every existing public read still
   works: `school_master` and `school_apartment_serving` (SQL 10 policies have no `TO` clause),
   the SQL 14/23/26/30 tables, and the RPCs. If any answers 401/42501, fix the grant first —
   otherwise turning anonymous sessions on empties the map.
3. Privacy policy revised (timetable storage, retention, deletion, de-identified aggregates).

Then:

4. Apply in the SQL editor after the user approves. Run after 12.
5. As anon: `GET /rest/v1/frontyard_posts?select=*` → 200 `[]`; `POST` → 401/42501;
   `rpc/create_frontyard_post` → 42501 (no session); `rpc/frontyard_feed` → 200.
6. As anonymous session A: create a [찾아요] post (published), an [모집해요] post (pending, not in
   the feed), a [어디초 소식] post (42501); a body with a phone number → 22023; a fourth post the
   same day → 54000. Save a timetable, read it back; as session B the same rows read `[]`.
7. As B: toggle interest twice (count 1 → 0); three different sessions report → post hidden.

Rollback: drop the twelve tables and twelve functions in reverse order — nothing earlier
references them. Parent timetables also live in device storage, so a rollback loses only the
server copy.

## 45: 학원 정보 입력 1차 (2026-11-29, 강비서 #39) — 초안, 운영 미적용

`sql/45_create_partner_submissions.sql` sits on SQL 33 (applied 2026-10-24 with 36, anonymous
sign-ins and Turnstile). It widens `providers.source` / program grades, adds
`providers.partner_confirmed_on` (NULL = not shown to parents), four tables
(`partner_submissions` and `provider_change_log` admin-only, `provider_transport` and
`provider_pickup_stops` public read), the submit/admin/parent RPCs, and the monthly pg_cron job
`partner-contact-retention` that clears contacts a year after review (privacy policy 8).
Apply only after the user approves, in the SQL editor. Local check: Postgres with
`sql/tests/supabase_stub.sql` → 33 → 45 → `sql/tests/45_partner_submissions_test.sql`.
Rollback: `sql/45_rollback_partner_submissions.sql` (unschedules the job; export
`partner_submissions` first if anything must be kept). 33 stays — 앞마당 uses it.

## Morning-care private research schema (2026-10-15/16)

Applied to `elementary_v2.0` with Supabase migration tools; public serving contracts are unchanged.
Repository filenames were generated by CLI `migration new` and retained under `sql/`:

1. `20261015121243_create_morning_care_research.sql` (remote version `20261015121639`, name `create_morning_care_research`).
2. `20261015202136_index_morning_care_research_foreign_keys.sql` (remote version `20261015202142`, name `index_morning_care_research_foreign_keys`).
3. `20261015202439_allow_partial_morning_care_schedule_fields.sql` (remote version `20261015202510`, name `allow_partial_morning_care_schedule_fields`).

Apply in that order after the existing school/care schema. Do not rerun CREATE SCHEMA against
an already migrated database. These files and remote versions are tracked explicitly rather
than treating the repository's entire numbered SQL catalog as an initialized CLI project.

`python -m etl.load_morning_care_research --write-sql` validates the reviewed sample and emits
`etl/runtime/morning-care/sample_load.sql`. Execute that reviewed SQL through an authorized
database connection/SQL editor/connector. It does not require exposing `care_research` in the
Data API. A repeated identical payload retains one batch; modified payloads append history.

The applied Seoul sample is one batch, 40 services/observations/schedules, 72 sources/source
links and 283 field assertions. All rows remain unconfirmed research, with zero escort links.
`verify_morning_care_research.sql` runs 19 rollback-only constraint and role checks for this
fixed pilot. Its exact 40/72/283 counts must be parameterized before using it after expansion.

The private-schema grants deny browser roles and grant server SELECT/INSERT only. Eight RLS
tables deliberately have no user policy. No public read model, frontend projection or recurring
schedule was added. See [the implementation record](../docs/research/morning-care-20261015/SCHEMA_PILOT_20261016.md)
for final advisor findings, reproducibility and the 606-school expansion boundary.

## 34: reclaim database space (2026-10-23) — 사용자 실행 대기

The free plan's 500 MB was at 491.97 MB. `sql/34_reclaim_database_space.sql` empties
`apartment_transaction_raw.raw_payload` (the full MOLIT record, 62% of each row, also kept in
private Storage under `molit-apartment-trade/` — all 280 files confirmed present) and drops the
redundant `school_apartment_serving_school_idx`. Dropping the empty legacy `schools` table was taken
out after the first run refused it (2BP01: legacy functions and the legacy `apartments` /
`apartment_school_mappings` foreign keys depend on it); nothing changed in that run. The uploader now
sends `{}` for `raw_payload`, so the space does not come back with the next load.

1. Part 1 in one run (a transaction). Part 2: each `VACUUM FULL` on its own, off-peak.
2. Before and after: `select pg_size_pretty(pg_database_size(current_database()));` and the
   per-table size query (top 25 by `pg_total_relation_size`).
3. As anon: `school_apartment_serving` and `apartment_transaction_monthly_serving` still answer 200.

Turning the monthly transaction schedule on adds roughly 15k rows a month; measure the growth
after the first run before deciding the plan tier.

## 35: lock legacy public objects (2026-10-24) — 운영 적용 완료

Security Advisor reported five CRITICAL findings, four of them the legacy objects already recorded in
`docs/research/audit2/SCHEMA_BASELINE_20261006.md` §1 and §4: `schools`, `apartments` and
`apartment_school_mappings` have RLS off with anon/authenticated write grants, and `index_usage_stats`
is a definer view. `sql/35_lock_legacy_public_objects.sql` enables RLS with no policies, revokes the
client grants and makes the view `security_invoker`. Nothing is dropped. No code in `src/`, `etl/`,
`scripts/` or `../api/` reads these objects.

`spatial_ref_sys` stays flagged: it belongs to the PostGIS extension, so enabling RLS fails with
"must be owner", and its contents are the public EPSG list. Moving PostGIS out of `public` would touch
every geometry column, so the finding is accepted.

1. Run the transaction once. The `spatial_ref_sys` revoke is optional and may only warn.
2. The two check queries at the bottom of the file: RLS true on all three, zero client grants.
3. Public smoke against production; Security Advisor should then show only `spatial_ref_sys`.

Applied through Supabase MCP as `lock_legacy_public_objects` on 2026-10-24.
Verified RLS on all three tables, `security_invoker=true` on the view, and no effective table
privileges for anon/authenticated on all four objects; service_role retains access.
Security Advisor ERROR findings dropped from five to one (`spatial_ref_sys`); WARN findings remain.
Production smoke passed home/canonical and app-shell checks, then stopped because
`/no-such-page-smoke` returned HTTP 200 instead of 404. Full browser smoke did not pass.
Direct local REST verification was unavailable because the Supabase hostname failed DNS resolution.

## 39: harden function access (2026-10-25) — 운영 적용 완료

Applied `sql/39_harden_function_access.sql` through Supabase MCP as
`harden_function_access`. The two capacity RPCs now reject authenticated non-admins
with SQLSTATE 42501, while ETL admins, service_role and direct database administrators
retain access. Their result columns are unchanged. The three legacy write RPCs
are executable only by service_role and database owners, not PUBLIC/anon/authenticated.
Fixed search_path on 60 non-extension application functions to
`pg_catalog, public, extensions, pg_temp`; verified anon/authenticated cannot CREATE
in public or extensions before applying. No extension-owned functions were altered.

Verification: rollback-only role tests checked non-admin denial on both capacity RPCs,
an existing ETL admin's access to both, anon denial on all five RPCs, and authenticated
denial on all three legacy writers. Service-role capacity queries succeeded. Anon reads
of school_master, school_apartment_serving and apartment_transaction_monthly_serving
still succeeded. School-name normalization, zero-distance PostGIS and contact-detection
samples returned the same results before and after. Security Advisor no longer reports
function_search_path_mutable (previously 60); its remaining ERROR is spatial_ref_sys.
Other WARN findings remain, including executable definer functions (the advisor detects
EXECUTE grants regardless of the new caller guard), GraphQL exposure and Auth settings.

Production public smoke still stops at `/no-such-page-smoke` returning 200. The local
release branch retains the catch-all rewrite to app.html; master already replaces it
with explicit app routes. Resolving this requires a production release of the routing
fix. No website release was performed as part of this database migration.

## 37: crawler daily counts (2026-10-24) — 사용자 실행 대기

`api/detail.js` adds one to `crawler_daily_counts` for each crawler request it answers (bot family,
route type, status class, latency bucket; no IP, no User-Agent, no path), so Naver Yeti's visits can be
seen at all — Vercel's request log keeps about an hour and no User-Agent
(`docs/seo/seo-crawler-access-audit.md`). Until 37 is applied the prerender skips the write silently.

1. Run the transaction once, after `12`.
2. Request a school page with a Yeti User-Agent, then
   `select * from crawler_daily_counts order by day desc, hits desc limit 20;` shows a `yeti` row.
3. Rollback is the two `DROP` statements in the file header.

Counts cover only requests that reach the function; an edge cache hit is not counted.

## 40: Serving refresh timeout (2026-11-03) — 적용 완료

`refresh_school_apartment_serving()` hit the statement timeout (57014) on all three attempts of
run 41523931995, after repeated rewrites of the capital tables. The refresh rolled back, so Serving
was unchanged. `40` sets `statement_timeout = '5min'` on that function only.

1. Run the single `ALTER FUNCTION` statement on its own (the SQL editor's transaction rejects a
   `VACUUM` in the same batch with 25001).
2. `SELECT proconfig FROM pg_proc WHERE proname = 'refresh_school_apartment_serving';` shows
   `{statement_timeout=5min}`.
3. Rollback: `ALTER FUNCTION public.refresh_school_apartment_serving() RESET statement_timeout;`

## 41: Serving excludes optional one-way choices (2026-11-04) — 적용 완료

The 2026-11-03/04 monthly applies rebuilt every region with `refresh_school_apartment_serving()`,
which unlike the ETL build never left out `optional_one_way` links. Serving went 48,189 → 61,437
rows and 경북 apartments showed six or more assigned schools. `41` adds the same filter the build
uses and restates SQL 40's timeout, since `CREATE OR REPLACE` resets function settings.

1. Apply the file. It was applied from the SQL editor; `etl/run_sql.py` (Management API, needs
   `SUPABASE_ACCESS_TOKEN`) can do the same from the shell.
2. `SELECT refresh_school_apartment_serving();` returned 48,525 on 2026-11-05. Serving had kept
   the bad rows until this ran — applying the file alone changes nothing on the site.
3. Checked with the anon key: 48,525 rows, 0 rows whose only role is `optional_one_way`, 경북 3,019.
   `proconfig` is `{search_path=public, pg_temp,statement_timeout=5min}`.
4. Rollback: re-run the function from SQL 19, then SQL 40.

## 42: reclaim ETL table space (2026-11-08) — applied 2026-11-15

One monthly apply (2026-11-06) grew the database by about 75 MB without adding rows and took it
past the 500 MB plan limit; on 11-08 a hand-run `TRUNCATE` and `VACUUM FULL` brought it from 539 to
449 MB. `42` adds `reclaim_etl_table_space(table)`, which does the same for one table at a time —
`CLUSTER` on the primary key, since `VACUUM` cannot run inside a function, or `TRUNCATE` of
`etl_staging_rows` when no run has been `started` in the last six hours. `run_maintenance` in
`etl/run_due_etl.py` calls it for every table an apply rewrites; until `42` is applied it prints
that it skipped and carries on.

1. Run the file once in the SQL editor.
2. `select * from public.reclaim_etl_table_space('apartment_property_history');` returns the
   before and after sizes.
3. Each call locks its table for a few seconds; public reads of that table wait meanwhile.
4. Rollback: `DROP FUNCTION public.reclaim_etl_table_space(TEXT);`

Applied 2026-11-15 in the SQL editor, before the 12-02 monthly run, which now reclaims instead of
skipping. Public tables measured 432.7 MB on 2026-11-14.

## 43: resolve apartment keys serving does not carry (2026-11-11) — applied 2026-11-12

On 2026-11-11, 39 of 46,650 published apartment keys had no serving row. Six belonged to
complexes merged under another key, and their addresses opened an empty map. The other 33 were
complexes with no school link at all (new or rebuilt complexes whose buildings did not match the
학구도 data), and their addresses also opened an empty map. `43` adds
`resolve_apartment_public_key(p_key)`, granted to anon. It answers one key at a time with
`served`, `moved` (with the current key), or `pending` (with name, address and position); the
key tables stay private. `api/detail.js` answers `moved` with a 301 and `pending` with a noindex
"배정 정보 준비 중" page, and the app does the same. Both treat a missing function as before, a
404 and an empty map, so the code can ship first.

1. Run the file once in the SQL editor.
2. Check it with the anon key (`POST /rest/v1/rpc/resolve_apartment_public_key`):
   `{"p_key":"1CY9KJAG"}` → `moved`, `0WZRPQNR` (served again since SQL 44's rebuild; use
   `{"p_key":"7C2XPGGX"}` → `moved`, `76BK3KSW`); `{"p_key":"36F5G7B3"}` → `pending`, 제일풍경채 옥정;
   `{"p_key":"28SEBP7H"}` → `served`; `{"p_key":"ZZZZZZZZ"}` → `[]`.
3. Rollback: `DROP FUNCTION resolve_apartment_public_key(TEXT);`

Applied 2026-11-12 in the SQL editor. Checked with the anon key: all four answers as above, and
of the 39 keys 6 answer `moved` and 33 `pending`. The site changes only once `release` carries
`api/detail.js` and the app.

## 44: one public key per complex in serving (2026-11-14) — applied 2026-11-15

SQL 41 picked the key per (school, complex) row, so a complex whose atoms carried different keys
and sat in different school zones got a different key on each row. On 2026-11-12 one complex did:
신반포 한신 25,26,27차 (`KAPT:A13790716`), `0WZRPQNR` on the 서울신동초 row and `KSQMMEG4` on the
서울반원초 row. `44` takes the key as `MIN` over all of the complex's rows; a complex whose rows
already shared a key keeps it.

1. Run the file once in the SQL editor.
2. `select refresh_school_apartment_serving();`, then
   `select * from reclaim_etl_table_space('school_apartment_serving');` (SQL 42) for the space the
   rewrite leaves.
3. `select canonical_complex_id from school_apartment_serving group by 1 having count(distinct
   complex_public_key) > 1;` → 0 rows. `prosrc` contains `complex_keys`.
4. Rollback: re-run SQL 41.

Applied and rebuilt 2026-11-15 (serving 48,918 rows, 46,610 complexes, 46,605 keys). The rebuild
did not keep 신반포 한신 as one complex: the masters it reads carry the three buildings as three
`APT:` complexes, so 25차 `0WZRPQNR` and 27차 `1CY9KJAG` (서울신동초) and 26차 `KSQMMEG4`
(서울반원초) are each served under their own key. `KAPT:A13403101` and `KAPT:A15101901` split the
same way. Why the serving rows before the rebuild grouped them differently from the masters was
not established — the masters are private. Checked with the anon key: every one of the 46,461
apartment URLs in the production sitemap is still served (46,450) or `moved` (11); none is lost.

## 46: same-name lookup index on serving (2026-12-09) — 운영 미적용, 승인 대기

Every `/apt` page (`api/detail.js`, `apartmentPage`) reads the complexes with this one's region,
district and name — plain equality on three columns, no ORDER BY. Without an index each edge-cache
miss scans all of serving (~49k rows, ~2,100 blocks). `46` adds a btree on
`(region, district, complex_name)` with `CREATE INDEX CONCURRENTLY`.

1. Run the one statement on its own in the SQL editor (CONCURRENTLY cannot run in a transaction).
2. `select indisvalid from pg_index where indexrelid = 'school_apartment_serving_name_lookup_idx'::regclass;` → `t`.
   If `f`, `drop index concurrently` it and run again.
3. The `EXPLAIN (ANALYZE, BUFFERS)` in the file's header uses the new index.
4. Rollback: `drop index concurrently if exists school_apartment_serving_name_lookup_idx;`

## 47: per-source ETL cadence (2026-12-09) — 운영 미적용, 승인 대기

대표 결정(12-09)으로 DB 부하를 줄이려 소스별 갱신 주기를 나눈다. `etl_schedules` 값만 바꾼다.

| 소스 | 전 | 후 | 다음 실행 |
|---|---|---|---|
| `kapt-basic` (아파트) | 매월 | 6개월(6·12월) | 2027-06-02 03:15 KST |
| `schoolinfo-basic`, `schoolinfo-grade-students` (학교·학급) | 매년(365일) | 6개월(6·12월) | 2027-06-02 03:15 KST |
| `school-notices` (학교 가정통신문, 새 행) | 없음 | 3개월(3·6·9·12월), 손으로 갱신 | 2027-03-01 알림 |
| `neis-academy` (학원) | 매월 | 그대로 | 2027-01-02 03:15 KST |

`monthly` + `cadence_value` N은 달력에 맞춘다(`run_recurring_etl.next_due_after`). 코드(같은 PR) 병합 뒤
적용한다. 앞서 적용해도 6월 1일 기한은 같지만 그다음 기한이 달력에 맞지 않는다.

1. 적용 전 값을 남긴다: `SELECT schedule_id, cadence_unit, cadence_value, max_age_hours, next_due_at, owner_note FROM etl_schedules;`
2. SQL 편집기에서 `47` 실행(다시 실행해도 같다).
3. 파일 끝 '확인' 질의로 값을 본다. 다음 Actions 실행 로그의 `etl_schedules (enabled):` 표에도 `monthlyx6`이 보인다.
4. 되돌리기: 파일 끝 '되돌리기' 블록에 1번 값을 넣어 실행.

`school-notices`는 정기 ETL이 돌리지 않는다. 감시 워크플로가 기한이 지나면 `etl-reminder` 이슈를 한 번 열고,
`load_school_afterschool.py`·`load_school_day_estimates.py --apply`가 기한을 다음 분기로 옮기면 닫는다.

## 48: serving refresh writes only changed rows (2026-12-09) — 운영 미적용, 승인 대기

`refresh_school_apartment_serving()`은 표 전체(약 4.9만 행)를 지우고 다시 넣었다. 정기 apply는 범위마다 불러
2026-12-02 실행에서 14번, 약 69만 행을 다시 썼다. `48`은 같은 결과를 임시 표에 만든 뒤 없어진 행만 지우고,
새 행은 넣고, 값이 다른 행만 고친다. `refresh_school_apartment_serving_changes()`가 (inserted, updated, deleted,
total)을 돌려주고, 옛 이름은 그것을 불러 total을 돌려준다. 코드는 새 함수가 없으면 옛 전체 재작성으로 돌아가므로
순서는 상관없다.

1. 로컬 검사(맨 Postgres 17, 운영 아님):
   `psql -v ON_ERROR_STOP=1 -f sql/tests/supabase_stub_serving.sql -f sql/08_create_school_apartment_serving.sql -f sql/44_serving_one_key_per_complex.sql -f sql/tests/48_keep_44_reference.sql -f sql/48_serving_refresh_changes_only.sql -f sql/tests/48_serving_refresh_test.sql`
   → `SQL 48 serving refresh: all checks passed` (2026-12-09 통과: 44의 전체 재작성과 같은 행, 안 바뀐 행은 updated_at도 그대로)
2. SQL 편집기에서 `48` 실행.
3. `SELECT * FROM refresh_school_apartment_serving_changes();` → 적용 직후라 (0, 0, 0, 약 4.9만) 기대.
   0이 아니면 마스터와 serving이 이미 달랐던 것이니 그 행을 본다(값은 44로 다시 만든 것과 같다).
4. 되돌리기: SQL 44 다시 실행, `DROP FUNCTION IF EXISTS refresh_school_apartment_serving_changes();`

## 49: 희망 시간 알리기 (2026-12-09, 강비서 #63 C1) — 운영 미적용, 승인 대기

부모가 학원 1~3곳 × 과목 × 요일·시간 × 학년·오가는 방법·시작 시기를 버튼으로만 골라 보낸다(자유 입력 칸 없음).
`demand_pilot_schools`(시범 8곳, 화면 `src/utils/demand/pilot.ts`와 단위 검사로 맞춤), `demand_requests`·`demand_request_slots`
(RLS만, 정책 없음 — 브라우저 직접 접근 불가), 함수 `submit_demand_request`·`withdraw_demand_request`·`my_demand_requests`
(authenticated = 익명 로그인), `search_demand_providers`(anon, 수원·용인 공개 학원 이름 찾기), `demand_admin_report`(is_etl_admin,
3명 미만 칸은 NULL), 운영자 알림 `demand_alerts`·`demand_threshold_hits`와 `demand_admin_alerts`·`demand_admin_mark_alerts_seen`
(is_etl_admin)·`demand_take_alerts`(service_role, 바깥 발송기용), `purge_demand_requests`(service_role)와
pg_cron `demand-request-retention`(매월, 마지막 갱신 1년·취소 30일 뒤 삭제 — 처리방침 9항). SQL 33·45에 의존하지 않는다.
선행: 12(is_etl_admin), 14(academy_address_serving), 36(pg_cron·익명 로그인·Turnstile).

1. 로컬 검사(맨 Postgres 17, 운영 아님):
   `psql -v ON_ERROR_STOP=1 -f sql/tests/supabase_stub.sql -f sql/tests/49_demand_requests_seed.sql -f sql/49_create_demand_requests.sql -f sql/tests/49_demand_requests_test.sql`
   → `49 demand requests: all checks passed` (2026-12-09 통과. 되돌리기 뒤 다시 적용·두 번 적용도 확인)
2. **처리방침 시행일**(`src/content/privacy.json` `effectiveDate`)을 배포일로 채운다 — 비워 두어 public-smoke가 막는다.
3. SQL 편집기에서 `49` 실행. `SELECT school_id, region FROM demand_pilot_schools;` → 8행(학교가 school_master에 없으면 빠진다).
   `select jobname, schedule from cron.job where jobname = 'demand-request-retention';` → 1행.
   `select count(*) from search_demand_providers('수학', 'B000003979');` → 1~20(수원·용인 학원 이름 찾기).
   학원 거리는 제한하지 않는다(셔틀, 12-09) — 받는 범위는 `demand_provider_in_scope`(수원시·용인시).
4. 그 뒤 release 배포(화면은 함수가 없으면 '아직 준비 중인 기능이에요'로 실패하므로 순서는 SQL 먼저).
5. 운영 확인: 시범 학교(예: 심곡초)의 우리집 일정 빈 시간 → '학원에 희망 시간 알리기'로 한 건 보내고 /admin/demand에서
   권역 합계가 '3명 미만'으로 보이는지, 취소하면 목록에서 사라지는지 본다. 시험 행은 취소해 둔다(30일 뒤 삭제).
6. 되돌리기: 화면의 시범 학교 목록을 비운 판을 배포한 뒤 `sql/49_rollback_demand_requests.sql`.

## ETL 쓰기량 규칙 (2026-12-09)

- **바뀐 행만 쓴다.** 정기 apply(`run_recurring_etl.apply_run`)와 학원 갱신(`run_academy_refresh.apply_build`)은
  쓰기 전에 운영 행을 읽어 새 행·값이 다른 행만 staging·upsert한다(`etl/etl_write_diff.py`). `updated_at`,
  `source_as_of`와 K-apt 날짜 표기(`kapt_YYYY_MM_DD`)만 다른 행은 다시 쓰지 않으므로 이 칸들은 '마지막으로 바뀐 때'다.
  운영을 읽지 못하면(시간 초과) 그 표는 예전처럼 전부 쓴다.
- **serving은 마스터가 바뀐 범위에서만 다시 만든다.** 안 바뀐 범위는 행 수만 확인하고, 어긋나면 그때 다시 만든다.
- **공간 회수(SQL 42)는 필요할 때만.** 실행마다 표별로 쓴 행 수를 `etl/runtime/recurring_writes.jsonl`에 적고,
  그 실행에서 쓴 행이 표 크기의 20% 이상인 표만 CLUSTER한다(staging은 쓴 것이 있으면 TRUNCATE).
  12-02 실행은 11개 표를 모두 다시 써 154.7 MB를 돌려받았다. 작은 변화는 autovacuum이 자리를 재사용한다.

## 대량 apply 뒤 release 배포 (2026-12-09)

`api/detail.js`는 완전한 `/apt/*` 페이지를 엣지에 **30일** 캐시한다(`s-maxage=30일, stale-while-revalidate=7일`,
PR #27). 아파트·학교 반기 갱신(6·12월)이나 손으로 돌린 대량 apply로 serving이 바뀌면, 캐시된 아파트 페이지는
최대 30일(+7일) 동안 옛 배정·세대수를 보여 준다. 그래서:

1. apply가 끝나고 운영 수치(serving 행 수, `stale_rows_deleted` 확인)를 본 뒤,
2. 대표 승인을 받아 `release`에 한 번 배포한다(같은 커밋 재배포도 된다). Vercel 배포는 엣지 캐시를 새로 시작한다.
3. 배포 뒤 바뀐 단지 한두 곳의 `/apt/<key>`를 열어 새 값인지 본다.

학원만 바뀐 월간 실행은 배포하지 않는다. `/apt`의 '주변 학원·교습소·체육시설' 수도 최대 30일 늦게 바뀌지만,
캐시 30일이 바로 그 월간 주기에 맞춘 값이고 수십 곳 안팎의 변화라 배정·단지 정보만큼 중요하지 않다.
학교·허브 페이지 캐시는 하루라 따로 배포하지 않아도 된다.
