import React from 'react'
import { LoaderCircle, RotateCw } from 'lucide-react'
import BottomSheet from '../ui/BottomSheet'

interface ApartmentLoadErrorSheetProps {
  isOpen: boolean
  retrying: boolean
  onRetry: () => void
  onClose: () => void
}

/**
 * 주소로 연 단지 정보를 불러오지 못했을 때. 대개 서버가 잠깐 바쁜 순간의 시간 초과라
 * 다시 시도하면 열린다. 예전에는 아무 말 없이 지도만 보여서 상세가 사라진 것처럼 보였다.
 */
const ApartmentLoadErrorSheet: React.FC<ApartmentLoadErrorSheetProps> = ({ isOpen, retrying, onRetry, onClose }) => (
  <BottomSheet
    isOpen={isOpen}
    onClose={onClose}
    title="아파트 정보를 불러오지 못했어요"
    snapPoints={[0.11, 0.32, 0.5]}
    defaultSnap={1}
    swipeDownBehavior="minimize"
  >
    <div className="mx-auto w-full max-w-4xl space-y-4 px-4 py-3" data-testid="apartment-load-error" role="alert">
      <p className="text-sm leading-6 text-gray-700">
        잠시 연결이 원활하지 않아 이 단지의 배정 학교와 정보를 가져오지 못했습니다.
        잠시 뒤 다시 시도해 주세요.
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          className="inline-flex flex-1 items-center justify-center gap-2 rounded-md bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
          data-testid="apartment-load-retry"
        >
          {retrying
            ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
            : <RotateCw size={16} aria-hidden="true" />}
          {retrying ? '다시 불러오는 중' : '다시 시도'}
        </button>
        <button type="button" onClick={onClose} className="flex-1 rounded-md border border-gray-300 px-4 py-2.5 text-sm font-medium text-gray-800 hover:bg-gray-50">
          지도 보기
        </button>
      </div>
    </div>
  </BottomSheet>
)

export default ApartmentLoadErrorSheet
