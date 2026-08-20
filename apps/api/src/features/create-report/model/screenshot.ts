import { MAX_SCREENSHOT_BYTES } from '@qa-assistant/shared/share';

export function normalizeScreenshot(file: FormDataEntryValue | null): File | null {
  if (!file || typeof file === 'string') return null;

  return file;
}

export async function isAllowedScreenshot(file: File): Promise<boolean> {
  if (file.size > MAX_SCREENSHOT_BYTES) return false;

  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const isPng =
    file.type === 'image/png' &&
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47 &&
    header[4] === 0x0d &&
    header[5] === 0x0a &&
    header[6] === 0x1a &&
    header[7] === 0x0a;
  const isJpeg = file.type === 'image/jpeg' && header[0] === 0xff && header[1] === 0xd8;

  return isPng || isJpeg;
}
