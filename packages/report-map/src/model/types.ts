import type {
  NormalizedQaAnnotation,
  QaAnnotation,
  QaCapturePacket,
  ShareableQaReport,
} from '@qa-assistant/shared/types';

export type DisplayAnnotation = QaAnnotation | NormalizedQaAnnotation;

export type ReportMapStatus =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'empty'
  | 'error'
  | 'expired'
  | 'unauthorized';

export interface ReportMapActionLabels {
  copyMarkdown?: string;
  copyAiPrompt?: string;
  developerView?: string;
  normalView?: string;
  originalPage?: string;
}

export interface ReportMapViewProps {
  report: ShareableQaReport | string | null | undefined;
  packet?: QaCapturePacket;
  screenshotObjectUrl?: string | null;
  isScreenshotLoading?: boolean;
  selectedAnnotationIndex: number;
  isDeveloperView: boolean;
  status?: ReportMapStatus;
  notice?: string;
  errorMessage?: string;
  actionLabels?: ReportMapActionLabels;
  onSelectAnnotation: (index: number) => void;
  onToggleDeveloperView: () => void;
  onCopyMarkdown: () => void | Promise<void>;
  onCopyAiPrompt: (index: number) => void | Promise<void>;
}
