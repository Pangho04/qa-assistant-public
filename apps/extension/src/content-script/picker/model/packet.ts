import type {
  QaAnnotation,
  QaCapturePacket,
  QaProjectContext,
} from '@qa-assistant/shared/types';

export function buildCapturePacket(
  annotations: QaAnnotation[],
  projectContext: QaProjectContext,
  context: {
    url: string;
    title: string;
    viewport: { width: number; height: number; devicePixelRatio: number };
    capturedAt: string;
  },
): QaCapturePacket {
  return {
    capturedAt: context.capturedAt,
    memo: '',
    page: { url: context.url, title: context.title },
    projectContext,
    viewport: context.viewport,
    element: annotations[0]?.element,
    annotations,
  };
}

export function packetFromAnnotations(
  annotations: QaAnnotation[],
  projectContext: QaProjectContext,
): QaCapturePacket {
  return buildCapturePacket(annotations, projectContext, {
    url: window.location.href,
    title: document.title,
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio,
    },
    capturedAt: new Date().toISOString(),
  });
}
