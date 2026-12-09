# Recurring ETL Scheduling

## Execution Model

The current builders depend on reviewed assignment files plus apartment, K-apt, and Schoolinfo inputs. `etl/portable_inputs_manifest.json` defines the eight-file build-complete portability contract, and `etl/prepare_portable_inputs.py --package` validates checksums and creates the ignored local ZIP/lock pair. Continue running ETL on this Windows workstation until a remote runner restores bundle v2 and reproduces the locked build results.

Validate or package the reviewed baseline without contacting Supabase:

```powershell
python etl/prepare_portable_inputs.py
python etl/prepare_portable_inputs.py --package
```

Do not commit the generated ZIP. Bundle v1 remains at `etl-source-snapshots/portable-inputs/elementary-reviewed-inputs-v1/2026-09-06/bundle.zip`. Build-complete bundle v2 was uploaded to `etl-source-snapshots/portable-inputs/elementary-reviewed-inputs-v2/2026-09-07/bundle.zip` on 2026-09-07; remote archive/member checksums and anonymous-access blocking were verified.

The repository-root workflow `.github/workflows/etl-portability-check.yml` is intentionally manual and read-only. Before its first run, configure repository Actions secrets named `SUPABASE_URL` and `SUPABASE_SERVICE_KEY`. The workflow restores bundle v2, reproduces all seven operational outputs, requires 52/52 backend checks, compares row counts and SHA-256 values with `etl/portable_readonly_baseline.json`, and uploads the comparison report. It does not update database tables or Serving rows.

`etl/run_due_etl.py` reads enabled rows from `etl_schedules`. Each start only collects source groups whose `next_due_at` is missing or past due:

- `apartment`: latest K-apt weekly attachment
- `school`: current-year Schoolinfo basic and grade datasets
- `school_zone`: disabled until polygon collection is automated

The runner creates an untracked runtime manifest, rebuilds and audits all operational outputs, updates Supabase, retries at most three times, and calls staging cleanup after success. Serving rows are refreshed only after all master upserts and validations succeed.

## Per-source cadence (from 2026-12-09, owner decision; SQL 47, 48)

To cut database load each source has its own cadence in `etl_schedules`, and an apply writes
only what changed. `.github/workflows/etl-recurring.yml` starts at **03:15 KST on the 2nd of each
month and every Monday**; its first step reads `etl_schedules` once (`run_due_etl.py
--github-output`) and stops there when nothing is due.

| source (`etl_schedules`) | group | cadence | next run (after SQL 47) | why |
|---|---|---|---|---|
| `kapt-basic` | apartment | 6 months: June, December | 2027-06-02 | owner decision 2026-12-09; K-apt is a monthly attachment but complexes change slowly |
| `schoolinfo-basic`, `schoolinfo-grade-students` | school | 6 months: June, December | 2027-06-02 | owner decision; 학교알리미 discloses in April-May, so June takes the new year |
| `school-notices` | none (by hand) | 3 months: March, June, September, December | reminder 2027-03-01 | owner decision; 가정통신문 for 방과후·맞춤형 times and 하교 예상, extracted and reviewed by hand |
| `neis-academy` | academy | monthly (unchanged) | 2027-01-02 | see the proposal below |
| `hakgudo-polygons` | - | disabled | - | 학구도 releases are detected by the Windows task and promoted by hand |
| `molit-apartment-trade` | transaction | disabled (SQL 27) | - | linkage gate not yet passed |

- **Calendar-aligned months.** `cadence_unit = 'monthly'` with `cadence_value` N is due on the 1st
  of the next month whose number is a multiple of N (`run_recurring_etl.next_due_after`): 6 is June
  and December, 3 is March/June/September/December, 1 every month. A run recovered late in its month
  does not push the next one later, and sources with one cadence fall due together.
- **Apartment and school in one pass.** Every scope build rebuilds both masters, whichever group
  asked. When both are due, `run_due_etl.scope_passes` runs one `apartment+school` build per scope
  with both sources in its manifest, instead of two full builds.
- **Monthly-cadence sources wait for the 2nd.** `next_due_after` stores 00:00 KST on the 1st;
  `run_due_etl.effective_due` holds the source until 03:00 KST on the 2nd, after the Windows task
  has uploaded the geocode cache, apartment supplement and shuttle register.
- **Why not daily.** The daily start (2026-12-03 to 12-09) cost one `etl_schedules` read on a quiet
  day, so it was cheap, but no source changes more often than monthly. The Monday start catches a
  2nd that GitHub skipped or delayed (12-02's start was 21 hours late; 12-09's 9.5 hours) or that
  failed: `next_due_at` moves only when a source succeeds. A week's wait for a retry is fine at
  these cadences; for a faster one, run the workflow by hand.
- **Changes only.** `run_recurring_etl.apply_run` reads the scope's production rows first and
  stages and upserts only new or different rows (`etl/etl_write_diff.py`); `run_academy_refresh`
  does the same for the three academy tables. Stamps (`updated_at`, `source_as_of`, the
  `kapt_YYYY_MM_DD` source labels) alone are not a change. A failed read falls back to writing the
  whole table. Serving is refreshed only when a master in the scope changed, and with SQL 48 the
  refresh itself writes only differing rows.
- **Space reclaim only when worth it.** Each writer appends rows written per table to
  `etl/runtime/recurring_writes.jsonl`; `run_due_etl.reclaim_space` rewrites (SQL 42) only a table
  whose rows written this run reach 20% of its size, and empties staging if anything was staged.
- **Quiet starts write nothing.** No maintenance, no space reclaim, no realm guard.
- **Failure issue.** A scheduled or `apply` run that fails **or is cancelled** opens or comments on
  one `etl-failure` issue titled `(Actions)`. After two failed scheduled runs the issue holds further
  scheduled applies (`Hold automatic writes` step) until someone closes it.
- **Watchdog.** `.github/workflows/etl-watchdog.yml` (10:00 KST daily, read only) runs
  `etl/check_etl_watch.py`: the recurring workflow is still enabled, it started from its schedule
  within 9 days (one missed start), and no source the recurring run executes is overdue more than
  8 days past `effective_due` (a missed 2nd plus the Monday catch-up; 2 days for a daily source).
  Problems go to one `etl-watchdog` issue, closed by the next clean check. A due `school-notices`
  is a reminder, not a problem: one `etl-reminder` issue, closed when
  `load_school_afterschool.py` or `load_school_day_estimates.py --apply` moves its due date
  (`run_recurring_etl.mark_source_refreshed`). GitHub disables a public repository's schedules after
  60 days without commits; that disables the watchdog too.
- **After a large apply, deploy `release` once.** `/apt/*` pages are edge-cached for 30 days
  (`api/detail.js`, PR #27). See `sql/EXECUTION_GUIDE.md`, "대량 apply 뒤 release 배포".
- **A school-only run prepares K-apt and the supplement.** Every scope build rebuilds the apartment
  master, so `run_due_etl.ensure_kapt()` fetches K-apt when the apartment group is not due and the
  apartment supplement is restored for any scope build (rehearsal 47096389982).
- **Rehearsal shows stale rows.** A rehearsal passes `--check-stale` to `run_recurring_etl.py`, which
  reads production and reports what an apply would delete as stale, and fails on the same 10% cap.
  It also reports `rows_to_write` (changed / built, per table) and the academy rehearsal prints
  `n of m rows new or changed`: the write volume an apply would have, measured read only.

### Write volume, before and after

2026-12-02's scheduled apply (apartment + academy due; 17 scopes, with retries):

| | rows written |
|---|---|
| staged then purged (`etl_staging_rows`) | 407,000 x 2 |
| upserted masters and links (6 tables) | 361,000 |
| serving rebuilt in full, 14 times | about 690,000 deleted + 690,000 inserted |
| academy tables upserted (3 tables) | 203,000 |
| space reclaim, all 11 tables rewritten | 154.7 MB returned |

Real changes were a small share: academy serving moved +1,818/-231 rows in 2026-11, and K-apt
regrouping touched hundreds to about a thousand complexes. With changes-only writes a month's
academy run writes a few thousand rows instead of 203,000, a semiannual apartment+school run
writes the changed complexes and links instead of 360,000 rows, and serving writes the rows that
moved instead of about 1.4 million. Apartment and school runs drop from 12 + 1 a year to 2
(together). Measure it on the first runs: each log prints `n of m rows new or changed` per table,
and `space reclaim not needed for …` for the tables it left alone.

### Other sources: current cadence and proposal (not changed)

- **Academy (`neis-academy`), monthly.** The heaviest writer (three tables replaced, 78k + 78k + 47k
  rows). New and closed academies do change monthly (2026-11: +1,818/-231 addresses), and parents
  look for them. Proposal: keep monthly now that only changes are written; if the database is
  still tight, quarterly (March/June/September/December, `cadence_value` 3) would cut it by two
  thirds, at the cost of openings and closings showing up to three months late. The Windows task
  (geocoding, 1st 21:00) stays monthly either way so its cache does not fall behind.
- **Apartment transactions (`molit-apartment-trade`), disabled.** Not run (SQL 27 linkage gate).
  Monthly is the natural cadence when enabled (MOLIT publishes deals monthly); with the 500 MB plan
  limit it should start only after SQL 34 and a plan decision, as before.
- **Care data (`collect_care_data.py --apply`, Windows task, monthly).** 학교알리미 care disclosure
  is published once a year (May), and the 다함께돌봄 center list changes slowly. Proposal: run it
  semiannually with the school sources (June, December), or at least skip the write when nothing
  changed. Not changed here: it runs on the Windows machine, outside `etl_schedules`.
- **학구도 (`hakgudo-polygons`), disabled.** Released March and September; promoted by hand. The
  June and December apartment runs apply a promoted release (a force run can apply it sooner).

## GitHub Actions (monthly, 2026-10 to 2026-11)

> Superseded by the daily start above; kept for the input, secret and rehearsal notes.


2026-10-24: 복원 단계와 `Run due ETL groups` 사이에 로컬 입력 사전검사를 연결했다.
`python -m etl.pivot_input_preflight --manifest etl/recurring_inputs_manifest.json`은
복원된 원본 경로의 29개 입력을 검사한다. ZIP 내부 검증은 기존 복원기가 담당하고,
이 단계는 복사된 뒤 빌더가 실제 읽을 파일을 확인한다. 종료 코드가 0이 아니면
GitHub Actions의 기본 실패 처리로 수집·적재 단계를 시작하지 않는다.
`etl/runtime/recurring_input_preflight.json`은 기존 `always()` 보고서 업로드에 포함된다.
로컬 관측 기준이나 학원 캐시를 요구하는 `--all`은 자동 실행에 연결하지 않았다.
직접 `run_due_etl.py`를 실행하는 로컬 경로는 변경하지 않았다.

`.github/workflows/etl-recurring.yml` at the repository root runs the same `run_due_etl.py`
on a GitHub runner, **once a month** (18:15 UTC on the 1st = 03:15 KST on the 2nd; the owner
decided on 2026-10-04 that monthly is enough). `etl_schedules` still decides what is due:
`kapt-basic` was moved from weekly to **monthly** the same day, and Schoolinfo stays annual
because the source itself is published once a year.

- **Inputs.** The runner starts from a bare checkout. The reviewed inputs the builders read but
  never fetch - each scope's school baseline, point assignments, the capital's review queue and
  resolved cases, and the 2024-10 apartment base from `archive/` - are bundled by
  `etl/recurring_inputs_manifest.json` (29 files, 37 MB, 6 MB zipped) and kept in the private
  bucket at `portable-inputs/elementary-recurring-inputs-v1/2026-10-04.2/bundle.zip`.
  `prepare_portable_inputs.py --restore-dir … --materialize` verifies every checksum and puts
  each file at its `source_path`. K-apt and Schoolinfo are fetched fresh by each run.
  **Rebuild and re-upload the bundle whenever a region is promoted or a reviewed input changes**:
  `python etl/prepare_portable_inputs.py --manifest etl/recurring_inputs_manifest.json --package --upload --verify-anon-blocked`
  after regenerating the manifest entries.
- **Secrets.** `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, and `KERIS_SCHOOLINFO_API_KEY`. The last
  is needed **every** month on a runner: the school build reads a Schoolinfo snapshot even when only
  apartments are due, and a runner has none, so `run_due_etl.ensure_schoolinfo()` fetches one per
  scope. It is never bundled - a bundled copy would roll statistics back after each annual refresh.
  The first Actions rehearsal (2026-10-04) confirmed K-apt is reachable from a GitHub runner. Nothing else in the chain reads the environment. A failed scheduled
  run is reported by GitHub's own failed-workflow email; `ETL_ALERT_WEBHOOK_URL` is optional.
- **Rehearsal.** A manual run defaults to `mode: rehearse`, which is `run_due_etl.py --rehearse`:
  every scope is collected, built and validated exactly as in a real run, and nothing is written.
  Use `force` to rehearse a group that is not due. Only the monthly schedule and a manual
  `mode: apply` write.
- **Cut-over.** Keep the Windows task until one scheduled Actions run has completed and its
  `etl_runs` rows and serving counts match; then disable the task
  (`Disable-ScheduledTask -TaskName "Elementary ETL Daily Check"`).

### What broke the Windows runs (2026-09-27 to 2026-10-04)

Three defects, all found by the first full rehearsals:

1. `run_recurring_etl.build_outputs()` called the builders with no scope, so they defaulted to
   every production region. That was the capital until other regions were promoted; afterwards no
   base master existed for the combined slug and every run stopped in `build_school_master_v2`.
   The scope is now always passed explicitly. No data was written by the failed runs.
2. K-apt has published 광주 and 전남 as `전남광주통합특별시` since its 2026-09-22 file. The
   registry already resolved the region, but `build_apartment_master_v1` compared addresses raw,
   so **no 광주·전남 complex matched K-apt** (전남 0 of 1,415). Addresses are now passed through
   `canonicalize_address` and the name index is keyed by the resolved region: 전남 705 and
   광주 884 matched. It surfaced only because `build_operational_masters.write_csv` skipped
   writing an empty result and left the previous run's file behind, which the audit then failed
   on; an empty result now truncates the file.
3. `run_due_etl` ran every non-capital region alone, but 세종 was promoted together with 충북
   and 충남 because its joint zones name schools across both borders
   (`미르초공주봉황초공동통학구역`). Built alone, three 세종 units matched no school and the
   audit failed. `run_due_etl.JOINT_SCOPES` now keeps that trio as one scope (`i10-m10-n10`),
   and `production_scopes()` is the single list of scopes that both the runner and the input
   bundle use. Schoolinfo for a multi-region scope is fetched for all of its regions.

### District reorganizations (인천, 2026-07-01)

School addresses come from the national school-location standard data, which still carried
인천's old districts (중구·동구·서구) on 2026-10-04 while Schoolinfo already had 제물포구·영종구·
서해구·검단구. `build_school_master_v2.current_district()` adopts Schoolinfo's district for a
matched school in a metropolitan region when the street part of both addresses is the same
(spacing and anything after a comma ignored), and the build report counts the changes under
`district_updates_from_schoolinfo` - 80 for the capital. A one-off database backfill was
considered and rejected: every monthly run upserts `school_master` from the build, so it would
have been reverted. The portability baseline was relocked for this change; only
`school_master_operational_v1` moved. Follow-up: `build_academy_marker_snapshot.py` still maps
the new names back to the old (`INCHEON_DISTRICT_MAP`); academy districts are not joined to
school districts anywhere, so it is cosmetic, but it should be inverted on the next academy upload.

## Academy Data in the Monthly Run

From 2026-10-06 the academy layer is a monthly group of its own, `academy` (schedule
`neis-academy`, `sql/25`). `run_due_etl.py` runs it once, nationwide, after the per-scope groups:
`etl/run_academy_refresh.py` collects NEIS academies and sports-dojo permits, geocodes only new
addresses (VWorld), rebuilds markers and proximity region by region, and **replaces** the three
academy serving tables, deleting what the build no longer has. The plan and its decisions are
`docs/operations/ACADEMY_REFRESH_PLAN.md`.

- Inputs the runner cannot fetch - the geocode cache and the two building-origin files - live in
  the private bucket under `etl-source-snapshots/academy-refresh/`. The run restores them first,
  and an apply run writes the cache back.
- It writes nothing if NEIS returns under 90% of the last completed run's rows for any region,
  if the sports-dojo source shrank by more than 15%, or if any region would lose more than 15% of
  its addresses or institutions. Last month's data then stays and the job fails.
- **Geocoding does not run on GitHub.** VWorld refuses foreign IPs (2026-10-06: every retry from
  the runner was a `transport_error`), and Kakao's Local API forbids storing results, so it is no
  substitute. The Windows task `Elementary Local Monthly ETL` (`etl/install_local_monthly_task.ps1`,
  1st of each month 21:00 KST, StartWhenAvailable) runs `run_academy_refresh.py --geocode-only`:
  collect NEIS and sports-dojo permits, geocode new and failed addresses, write the cache and a
  copy of the dojo snapshot to Storage. If the runner's own dojo collection fails (data.go.kr
  stalls now and then from GitHub), it uses that copy when it is at most ten days old. The runner skips
  geocoding and uses that cache, so an address that opens after the task ran waits a month. The
  task refuses to upload if more than 5% of its lookups fail to connect. Logs:
  `etl/logs/local-monthly-etl-*.log`.
- A failure there does not stop maintenance or the realm guard; the job still fails afterwards.
- Every run, due or not, still ends with `etl/apply_academy_realm_exclusion.py`, which keeps NEIS
  realm `직업기술` out of the serving tables. After a refresh it reports zero.
- The report is `runtime/recurring_academy_refresh.json`; `etl_runs.pipeline_name` is
  `elementary-academy-refresh`.

First applied by hand 2026-10-06 (run `34ebb91f`): addresses 78,820 -> 76,300 (+202, -2,722),
origin points 80,641 -> 80,220, summaries 46,927 -> 46,929; every region within -1.7% to -4.2%.

## This Machine's Monthly Task

`Elementary Local Monthly ETL` (registered by `etl/install_local_monthly_task.ps1`, runner
`etl/run_local_monthly_etl.ps1`) runs on the 1st at 21:00 KST, StartWhenAvailable, only while this
Windows user is logged in. It holds the steps that need a Korean IP (VWorld):

1. `build_apartment_supplement.py --fetch-kapt --upload` - complexes newer than the 2024-10 apartment
   base (docs/operations/NEW_COMPLEX_INTAKE_PLAN.md), to Storage `apartment-supplement/`. The monthly
   run restores them before the apartment build (`run_due_etl.restore_apartment_supplement`), and
   after it `publish_apartment_public_keys.py` issues keys for new complexes from the database's
   key tables and refreshes serving
2. `run_academy_refresh.py --geocode-only` - academy geocode cache and the sports-dojo copy, to Storage
3. `collect_care_data.py --apply` - school care disclosure (Schoolinfo apiType 59, published each May)
   and the 다함께돌봄 center list. It refuses to shrink either table by more than a fifth.

Each step runs even if the one before failed.

## Failure Alerts

Both halves report to one place: a GitHub issue labelled `etl-failure` in this repository.
A scheduled or `apply` Actions run that fails opens one ("월간 ETL 실패 (Actions)") or comments on
the open one; the Windows task does the same through the `gh` CLI logged in on this machine
("월간 ETL 실패 (Windows 작업)"). GitHub notifies the repository owner. Close the issue after the
rerun succeeds. `ETL_ALERT_WEBHOOK_URL` (a chat webhook) is still read by `run_due_etl.py` if set.

## Schoolinfo Year

A runner starts without Schoolinfo snapshots, so every run fetches them. Grade statistics are
disclosed in May; from January until then the current year is empty or partial. `collect_school`
takes the current year only when its grade rows reach 70% of its school rows (2026: 81-100%), and
otherwise deletes those files and uses the year before.

## School Zones (학구도), Twice a Year

학구도 is released every March and September (`schoolzone.emac.kr` → 공공데이터 목록,
"초등학교 통학구역 및 공동통학구역(YYYY.MM.DD.)"), with a matching 초중고 학교 위치 file. The site
refuses scripted downloads, so:

Detection is automatic: step 4 of this machine's monthly task (`etl/check_school_zone_release.py`)
reads the list page, and when a release newer than the one in use appears it opens a GitHub issue
("학구도 새 판 YYYY.MM.DD", label `school-zone-release`). If the attachment downloads, it also unzips
both files into the folders below and runs the comparison, putting the counts in the issue; if the
site still answers with its error page (every attachment, October 2026, including in a browser), it
comments monthly until it does. Promotion (step 3) stays a reviewed, manual step.

1. Download both in a browser into `etl/data/hakgudo/<YYYYMMDD>/` and
   `etl/data/schoolzone/<YYYYMMDD>/`, and unzip the shapefile into `extracted/`.
2. `python etl/compare_school_zone_release.py --shp <new .shp> --release <YYYYMMDD>` rebuilds every
   scope's point assignments into `etl/runtime/school_zone_<release>/` and reports, per scope, how
   many apartments change zone. It writes nothing the ETL reads.
3. Review the moved apartments (`comparison.json`, `moved`). Then copy the new
   `apartment_point_assignments*.csv` over `etl/local_outputs_20260320/`, point
   `build_local_assignment_etl.SHP` at the release, publish a new inputs bundle
   (`recurring_inputs_manifest.json` version bump, `prepare_portable_inputs.py --package --upload`),
   and let the next monthly run apply it.

In use: the 2026-09-20 release, promoted 2026-11-11 (inputs bundle `2026-11-11.1`; the first run
to apply it is the scheduled run of 2026-12-02 03:15 KST). Promotion also added six schools the
2026-03-20 school location file lacked to their scope baselines (`school_master_v1_*.json`), taken
from `한국교육시설안전원_초중등학교위치_20261001.csv`: 회천새봄초, 평안초, 위례해솔초 (capital),
참미르초 (f10, address and offices written in the 광주광역시 form the rest of the baseline uses),
신연초 (c10), 신문초 (s10). Without 회천새봄초 the four 양주 complexes that moved into its new zone
would have had no school. The new-complex supplement was rebuilt on the new release and uploaded
2026-11-12 (818 complexes, 13 of them in a new zone). The first rebuild produced 58 instead of 821:
it took K-apt codes no published complex uses, and the supplement's own complexes are published
since the 2026-11-06 recovery. Fixed in 9d0dff5: a complex whose components are `KAPT<code>` is the
supplement's own, a supplement code already published stays even if a base complex now carries it
(dropping the atom would 404 its address), and a holder approved more than five years before the
K-apt date is a redevelopment. The three dropped were never published (운암 1·2단지, 광양 와우). Five
complexes are now published twice, from the supplement and from the base (`also_in_base_list` in
the report); merging them waits on SQL 43 so their keys answer `moved`.
Bundle `2026-11-14.1` (2026-11-14) corrects four schools the location file re-issued under new
IDs, keeping the old IDs because they are the public URLs (`etl/school_id_aliases.json`): 천보초
lost the "(폐교)" its old ID carried, 오산초 moved to 고을1길 27, and 달전초 moved to its 2026 building
and lost a second, empty entry. 김제 비룡초 closed 2026-03-01; it left the p10 baseline, and the
19 complexes of 김제초비룡초공동 keep 김제초 only (`INACTIVE_ZONE_SCHOOL_LABELS`). Applied to production
2026-11-15 for capital, p10 and r10 (OPERATION_PLAN Update Log). A school dropped from a baseline has to be
deleted by hand before the run, because the runner never deletes school rows and then checks their count. Bundle `2026-11-18.1` drops 14 closed schools
from seven baselines (`closed` in `etl/school_id_aliases.json`); their production rows were deleted the same day. Bundle `2026-11-19.1` renames seven schools in d10 and r10
(`renamed` in `etl/school_id_aliases.json`).

History: the 2026-09-20 release was published 2026-10-02; its attachment
did not download from the site at all, in a browser either (owner, 2026-10-08). The monthly task
fetched it on 2026-11-01. In that release 광주 and 전남 carry the merged 전남광주통합특별시 code
(`SD_CD` 12), which the builder did not read until 2026-11-10 (`MERGED_ZONE_SD`), so the first
comparison reported all 2,720 apartments there as moved. Rerun with the fix: 37 apartments change
zone (capital 9, 전남 구례 4, p10 9, r10 11, s10 4) and 4 are only renamed; 광주 has none.

## Manual Checks

Run from `elementary-v2/`:

```powershell
python etl/run_due_etl.py
python etl/run_due_etl.py --force apartment
```

Both commands are read-only due checks. A production execution requires explicit `--apply`:

```powershell
python etl/run_due_etl.py --force apartment --apply
```

Set `ETL_ALERT_WEBHOOK_URL` in `.env` for Slack-compatible failure notifications. The service-role key must remain in `.env` and must never use a `VITE_` prefix.

## Windows Task Scheduler

Register the daily 03:15 task:

```powershell
powershell -ExecutionPolicy Bypass -File etl/install_windows_etl_task.ps1
```

The default task runs only while the current Windows user is logged in, avoids overlapping instances, starts a missed run when possible, and limits execution to four hours. Logs are written under `etl/logs/`.

Verify registration without running ETL:

```powershell
Get-ScheduledTask -TaskName "Elementary ETL Daily Check"
```
