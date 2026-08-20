export function Home() {
  return (
    <main className="min-h-screen bg-slate-950 text-slate-50">
      <section className="mx-auto grid min-h-screen max-w-5xl content-center gap-8 px-6 py-12">
        <div className="grid gap-3">
          <p className="text-sm font-bold text-sky-300">QA Assistant Web</p>
          <h1 className="text-4xl font-black tracking-normal">QA 리포트 맵</h1>
          <p className="max-w-2xl text-base leading-7 text-slate-300">
            리뷰어가 공유한 리포트 URL을 열면 스크린샷, 번호 영역, 코멘트, 개발자 정보를
            한 화면에서 확인할 수 있습니다.
          </p>
        </div>
      </section>
    </main>
  );
}
