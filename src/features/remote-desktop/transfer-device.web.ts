// [INPUT]: nothing (the browser has no phone clipboard or storage to hand over).
// [OUTPUT]: the same names as transfer-device.ts, all unsupported.
// [POS]: Web/PWA twin of `transfer-device.ts`: `transferDeviceSupported` is false, so the Options sheet never offers the Transfer group.
// [PROTOCOL]: 变更时更新此头部
import type { DownloadOffer, DownloadSink, UploadSource } from './transfer';

export const transferDeviceSupported = false;

export async function readPhoneImage(): Promise<UploadSource | null> {
  return null;
}

export async function pickPhoneFile(): Promise<UploadSource | null> {
  return null;
}

export async function openSink(_offer: DownloadOffer): Promise<DownloadSink> {
  throw new Error('unsupported');
}
