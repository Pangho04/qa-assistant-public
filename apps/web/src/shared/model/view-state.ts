import type { ReportSharePayload } from '@qa-assistant/shared/share';

export type ViewState =
  | { status: 'home' }
  | { status: 'loading'; reportId: string }
  | { status: 'ready'; reportId: string; token: string; payload: ReportSharePayload }
  | { status: 'error'; reportId?: string; message: string }
  | { status: 'uninstalling'; displayName: string | null }
  | { status: 'uninstallSuccess'; displayName: string | null }
  | { status: 'uninstallError'; displayName: string | null; message: string };
