export function LoadingState() {
  return (
    <section className="mx-auto grid min-h-[60vh] max-w-xl place-items-center px-6">
      <div className="grid place-items-center gap-4 text-center" role="status">
        <span
          aria-hidden="true"
          className="h-8 w-8 animate-spin rounded-full border-2 border-slate-700 border-t-blue-400"
        />
        <p className="text-sm font-bold text-slate-300">
          리포트 데이터를 불러오는 중입니다.
        </p>
      </div>
    </section>
  );
}
