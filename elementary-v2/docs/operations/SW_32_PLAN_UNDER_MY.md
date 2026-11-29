# SW-32 입학까지를 MY 아래로 (2026-11-29)

대표님 결정(#23·#32): 시간표(우리집 일정)는 한 주만 맡는다. 입학까지는 MY 아래 화면이 된다.

| 무엇 | 전 | 후 |
|---|---|---|
| 주소 | `/timetable?face=timeline` | `/my/plan` |
| 옛 주소 | — | Vercel `redirects` 308 → `/my/plan`(질의 유지), 앱도 같은 주소로 바꿔 씀(`legacyPlanTarget`) |
| 들어가는 곳 | MY 링크, 가이드 다음 단계, 홈·가이드 목록 카드 | 같은 곳, `planPath('timeline')`·콘텐츠 href가 `/my/plan` |
| 머리 | 입학까지 / 우리 아이 한 주 탭 | `← MY` + `입학까지`, 위 MY 아이콘이 켜지고 아래 메뉴는 켜지지 않음 |
| 탭 제목 | 우리집 일정 | 입학까지 일정 \| 어디초 |

## 측정 (MEASUREMENT_PLAN.md 8절)

- 화면 기록은 그대로다. `timetable_view`의 `face=timeline`, GA `page_title`(우리집 일정 | 어디초), `plan_start`의 `face`가 같다.
- `entry_point`: `/my/plan`에서 다른 화면으로 가면 옮기기 전과 같은 `timetable`로 센다(`funnelMeasurement.entryPointOf`). MY에서 들어오면 `my`다.
- 바뀌는 것은 `page_location`뿐이다. 보고서에서 입학까지를 볼 때 `/my/plan`과 옛 주소를 함께 거른다.
- `guide_next_step_click`의 `face`는 `/my/plan` href도 `timeline`으로 센다.

## 검증

- 단위: `familyPlanCore.test.ts`(옛 주소 판정·질의 유지), `funnelMeasurement.test.ts`(entry_point 유지).
- public smoke: 옛 주소 308·`?item=` 유지, `/my/plan` 앱 셸, MY → 입학까지 → MY, 아래 메뉴 우리집 일정은 한 주.
