export function UninstallView({
  displayName,
  message,
  status,
}: {
  displayName: string | null;
  message?: string;
  status: 'loading' | 'success' | 'error';
}) {
  const titleByStatus = {
    error: '등록 해제 실패',
    loading: '등록 해제 중',
    success: '등록 해제 완료',
  };
  const bodyByStatus = {
    error: message || '등록 해제 중 오류가 발생했습니다.',
    loading: '확장 프로그램 삭제 요청을 처리하고 있습니다.',
    success: '이 브라우저의 QA Assistant 사용 등록을 해제했습니다.',
  };
  const title = titleByStatus[status];
  const body = bodyByStatus[status];

  return (
    <main className="grid min-h-screen place-items-center bg-slate-950 px-6 text-slate-50">
      <section className="grid w-full max-w-md gap-4 rounded-lg border border-slate-800 bg-slate-900 p-6 shadow-2xl">
        <p className="text-sm font-bold text-sky-300">QA Assistant</p>
        <h1 className="text-2xl font-black">{title}</h1>
        <p className="text-sm leading-6 text-slate-300">{body}</p>
        {displayName ? (
          <p className="rounded-md bg-slate-950 px-3 py-2 text-sm text-slate-400">
            대상 사용자: <strong className="text-slate-100">{displayName}</strong>
          </p>
        ) : null}
      </section>
    </main>
  );
}
