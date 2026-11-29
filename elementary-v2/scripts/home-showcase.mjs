/** Fetch the representative school's published afternoon data once at build time. */

import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DAYS = ['월', '화', '수', '목', '금']
const LATEST = ['latest_end_mon', 'latest_end_tue', 'latest_end_wed', 'latest_end_thu', 'latest_end_fri']

const readEnvFile = async () => {
  try {
    const text = await fs.readFile(path.join(projectRoot, '.env'), 'utf8')
    for (const line of text.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue
      const [key, ...rest] = trimmed.split('=')
      if (!process.env[key]) process.env[key] = rest.join('=').trim()
    }
  } catch {
    // Vercel supplies the variables directly.
  }
}

/**
 * 겹치거나 붙은 시간 창을 하나로 합친다(['13:40','15:00', ['드럼', …]] 꼴).
 * 세 번째 값은 그 창에 든 반의 실제 강좌 이름(slots.courses, 시작 순·중복 없음) — 홈 막대 칸 안에 쓴다(2026-11-29 대표님 A안).
 */
const unionWindows = (rows) => {
  const sorted = rows
    .map((row) => ({ start: clock(row.start_time), end: clock(row.end_time), courses: Array.isArray(row.courses) ? row.courses : [] }))
    .filter(({ start, end }) => start && end && start < end)
    .sort((a, b) => (a.start === b.start ? a.end.localeCompare(b.end) : a.start.localeCompare(b.start)))
  const merged = []
  for (const { start, end, courses } of sorted) {
    const last = merged[merged.length - 1]
    if (last && start <= last[1]) { if (end > last[1]) last[1] = end } else merged.push([start, end, []])
    const names = merged[merged.length - 1][2]
    for (const name of courses) if (name && !names.includes(name)) names.push(name)
  }
  return merged
}
// 저학년(1학년 포함·3학년 이하) 방과후만 — summary의 latest_end(timeline_basis 'lower')와 같은 기준.
// 돌봄내(돌봄 아이만) 창과 전학년·학년 미기재 반은 학교 상세 '초1 오후 한눈에'의 진한 막대 기준을 따라 넣지 않는다.
const GRADE1_AFTERSCHOOL = new Set(['저학년방과후'])

const clock = (value) => (/^\d{2}:\d{2}/.test(String(value || '')) ? String(value).slice(0, 5) : null)

export const loadShowcase = async (schoolId) => {
  await readEnvFile()
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL
  const key = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY
  if (!url || !key || !schoolId) return null
  const get = async (table, params) => {
    const response = await fetch(`${url}/rest/v1/${table}?${new URLSearchParams(params)}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) throw new Error(`${table} -> ${response.status}`)
    return response.json()
  }
  try {
    const id = `eq.${schoolId}`
    const [schools, days, hours, summary, slots, programs] = await Promise.all([
      get('school_master', { select: 'school_id,school_name', school_id: id }),
      get('school_day_estimate_weekdays', { select: 'weekday,dismissal', school_id: id, order: 'weekday' }),
      get('school_care_hours', { select: 'status,afternoon_end', school_id: id }),
      get('school_afterschool_summary', { select: [...LATEST, 'slot_status'].join(','), school_id: id }),
      get('school_afterschool_slots', { select: 'kind,weekday,start_time,end_time,place,courses', school_id: id, order: 'weekday,start_time' }).catch(() => null),
      get('school_afterschool_programs', { select: 'kind,name,grade1,weekdays,place', school_id: id }).catch(() => null),
    ])
    // 요일별 강좌 수: 그 요일에 열리는 1학년 대상 반이 있는 강좌 이름 수(돌봄내 반 제외). 학교 상세 '1학년 방과후'와 같은 기준
    const courseCount = (kind, label) => programs?.length
      ? new Set(programs.filter((row) => row.kind === kind && row.grade1 === 'true' && !row.place && String(row.weekdays || '').includes(label)).map((row) => row.name)).size
      : null
    const school = schools[0]
    if (!school || !days.some((row) => clock(row.dismissal))) return null
    const hoursRow = hours[0]
    const latest = summary[0]
    return {
      generatedAt: new Date().toISOString().slice(0, 10),
      school: {
        id: school.school_id,
        name: school.school_name,
        careEnd: hoursRow?.status === 'stated' ? clock(hoursRow.afternoon_end) : null,
        // 시간대 자료(SQL 38)가 있을 때만 요일별 창을 싣는다. 없으면 화면이 '자료 없음'으로 적는다.
        hasSlots: Boolean(slots?.length),
        days: DAYS.map((label, index) => ({
          label,
          dismissal: clock(days.find((row) => row.weekday === index + 1)?.dismissal),
          afterschoolEnd: latest ? clock(latest[LATEST[index]]) : null,
          afterschool: unionWindows((slots || []).filter((row) => row.weekday === index + 1 && !row.place && GRADE1_AFTERSCHOOL.has(row.kind))),
          custom: unionWindows((slots || []).filter((row) => row.weekday === index + 1 && !row.place && row.kind === '맞춤형')),
          // 1학년도 듣지만 고학년 위주인 전학년 반 — 학교 상세처럼 연하게 잇는다
          afterschoolWide: unionWindows((slots || []).filter((row) => row.weekday === index + 1 && !row.place && row.kind === '전학년방과후')),
          afterschoolCourses: courseCount('방과후', label),
          customCourses: courseCount('맞춤형', label),
        })),
      },
    }
  } catch (error) {
    process.stdout.write(`showcase    skipped (${error.message})\n`)
    return null
  }
}
