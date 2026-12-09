/** /admin 아래 운영 화면끼리 오가는 탭. 화면마다 따로 로그인 상태를 확인한다. */
const TABS = [
  { path: '/admin/etl', label: 'ETL' },
  { path: '/admin/social', label: '인스타그램' },
  { path: '/admin/partner', label: '학원 입력' },
  { path: '/admin/demand', label: '희망 시간' },
]

export default function AdminTabs() {
  const here = window.location.pathname.replace(/\/$/, '')
  return (
    <nav className="admin-tabs" aria-label="운영 화면">
      {TABS.map((tab) => <a key={tab.path} href={tab.path} aria-current={here === tab.path ? 'page' : undefined}>{tab.label}</a>)}
    </nav>
  )
}
