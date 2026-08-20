/**
 * AI 작성 중 로딩 화면. 팝업을 가득 채우는 중앙 정렬 스피너 + 문구.
 * 취소/조작 버튼 없음 (spec §4).
 */
export function StepLoading() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
      <div className="h-10 w-10 animate-spin rounded-full border-4 border-slate-700 border-t-emerald-400" />
      <p className="text-sm font-bold text-slate-200">AI 작성 중...</p>
      <p className="text-[11px] leading-relaxed text-slate-500">
        선택한 요소와 코멘트로 리포트를 생성하고 있습니다.
      </p>
    </div>
  );
}
