import type { ReactNode } from 'react';

export function HeaderAction({
  children,
  disabled,
  onClick,
}: {
  children: ReactNode;
  disabled?: boolean;
  onClick?: () => void | Promise<void>;
}) {
  return (
    <button
      className="cursor-pointer rounded-full border border-slate-700 px-4 py-2 text-xs font-bold text-slate-200 transition hover:border-blue-400 hover:bg-slate-800 active:bg-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400 disabled:cursor-not-allowed disabled:opacity-50"
      disabled={disabled}
      type="button"
      onClick={() => {
        void onClick?.();
      }}
    >
      {children}
    </button>
  );
}
