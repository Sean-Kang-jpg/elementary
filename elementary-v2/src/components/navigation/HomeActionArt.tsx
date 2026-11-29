/**
 * 홈 첫 화면 두 버튼의 작은 그림(2026-11-29 대표님 의견 "홈이 단출하다"). 사진이 아니라 앱 화면의 축소판이다 —
 * 시간표는 '빈 시간 지도'의 칸 색(돌봄 초록·방과후 파랑·빈 시간 주황 점선·학원 보라·보호자 귀가선),
 * 학교 찾기는 학구 경계와 배정 학교 핀. 글자는 넣지 않는다(작은 글씨가 생기지 않게). 둘 다 장식이라 읽지 않는다.
 */
export function TimetableArt() {
  return (
    <span className="home-art home-art--timetable" aria-hidden="true">
      <span className="home-art__day">
        <span className="home-art__school" />
        <span className="home-art__line home-art__line--school" />
        <span className="home-art__block" data-kind="care" style={{ top: '22%', height: '19%' }} />
        <span className="home-art__block" data-kind="afterschool" style={{ top: '42%', height: '15%' }} />
        <span className="home-art__gap" style={{ top: '58%', height: '11%' }}><i /></span>
        <span className="home-art__block" data-kind="academy" style={{ top: '70%', height: '13%' }} />
        <span className="home-art__home" />
        <span className="home-art__line home-art__line--home" />
      </span>
    </span>
  )
}

export function SchoolMapArt() {
  return (
    <span className="home-art home-art--map" aria-hidden="true">
      <svg viewBox="0 0 120 80" preserveAspectRatio="xMidYMid slice" focusable="false">
        <rect width="120" height="80" fill="#f3efe6" />
        <path d="M-4 54 C 30 46, 60 62, 124 40" stroke="#fff" strokeWidth="7" fill="none" />
        <path d="M40 -4 L 52 84" stroke="#fff" strokeWidth="6" fill="none" />
        <path d="M86 -4 C 82 30, 96 56, 92 84" stroke="#fff" strokeWidth="4" fill="none" />
        <path d="M14 12 L 74 8 L 80 46 L 58 70 L 18 62 Z" fill="#c94f3a" fillOpacity="0.1" stroke="#c94f3a" strokeWidth="1.5" strokeDasharray="4 3" strokeLinejoin="round" />
        <g fill="#d9d1c5">
          <rect x="22" y="20" width="9" height="12" rx="1.5" />
          <rect x="24" y="40" width="10" height="8" rx="1.5" />
          <rect x="60" y="18" width="8" height="12" rx="1.5" />
          <rect x="62" y="50" width="9" height="9" rx="1.5" />
          <rect x="98" y="12" width="10" height="9" rx="1.5" />
          <rect x="100" y="60" width="9" height="11" rx="1.5" />
        </g>
        <rect x="30" y="47" width="10" height="9" rx="1.5" fill="#3d6fd6" />
        <path d="M39 47 L 54 38" stroke="#3d6fd6" strokeWidth="1.5" strokeDasharray="2.5 2" fill="none" />
        <g transform="translate(48 16)">
          <path d="M8 0 C 3.6 0 0 3.5 0 7.8 C 0 13.6 8 21 8 21 C 8 21 16 13.6 16 7.8 C 16 3.5 12.4 0 8 0 Z" fill="#c94f3a" />
          <circle cx="8" cy="8" r="3.4" fill="#fff" />
        </g>
      </svg>
    </span>
  )
}
