import { useState } from 'react'
import { partnerPath } from '../../utils/partner/links'

const ORIGIN = 'https://wherecho.co.kr'

/** QR을 PNG로 그린다(여백 4칸). qrcode-generator는 운영자 화면에서만 불러온다. */
const qrPng = async (text: string): Promise<string> => {
  const { default: qrcode } = await import('qrcode-generator')
  const qr = qrcode(0, 'M')
  qr.addData(text)
  qr.make()
  const count = qr.getModuleCount()
  const scale = 10
  const margin = 4
  const size = (count + margin * 2) * scale
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const context = canvas.getContext('2d')!
  context.fillStyle = '#fff'
  context.fillRect(0, 0, size, size)
  context.fillStyle = '#000'
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (qr.isDark(row, col)) context.fillRect((col + margin) * scale, (row + margin) * scale, scale, scale)
    }
  }
  return canvas.toDataURL('image/png')
}

/**
 * 학원별 /partner 링크 복사와 QR 내려받기(2026-11-29 대표님 승인). 링크는 entry=link, QR은 entry=qr로
 * GA4 partner_view에서 구분된다. 학원과 학교가 미리 골라진 채로 열린다.
 */
export default function PartnerLinkTools({ academy, school, name }: { academy?: string; school?: string; name?: string }) {
  const [message, setMessage] = useState('')
  const link = `${ORIGIN}${partnerPath({ entry: 'link', academy, school, name })}`
  const qrLink = `${ORIGIN}${partnerPath({ entry: 'qr', academy, school, name: school ? undefined : name })}`
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); setMessage('링크를 복사했어요.') } catch { window.prompt('링크를 복사해 주세요.', link) }
  }
  const download = async () => {
    try {
      const anchor = document.createElement('a')
      anchor.href = await qrPng(qrLink)
      anchor.download = `wherecho-partner-${(name || academy || school || 'qr').replace(/[^\p{L}\p{N}_-]+/gu, '_')}.png`
      anchor.click()
      setMessage('QR 이미지를 내려받았어요.')
    } catch {
      setMessage('QR을 만들지 못했어요.')
    }
  }
  return (
    <div className="partner-admin__links">
      <code title={link}>{link.replace(ORIGIN, '')}</code>
      <button type="button" onClick={() => void copy()}>링크 복사</button>
      <button type="button" onClick={() => void download()}>QR 내려받기</button>
      {message && <span role="status">{message}</span>}
    </div>
  )
}
