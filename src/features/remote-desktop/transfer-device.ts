// [INPUT]: the phone's clipboard (expo-clipboard), the document picker (expo-document-picker), the app's cache folder
//          (expo-file-system) and the system share sheet / Android's folder picker for saving a file from the Mac.
// [OUTPUT]: `transferDeviceSupported`, `readPhoneImage()` and `pickPhoneFile()` (→ an UploadSource, or null), and
//           `openSink(offer)` (→ the DownloadSink for what the Mac sends) — the device half of transfer.ts.
// [POS]: The only place that touches phone storage for Remote Desktop clipboard media; `transfer-device.web.ts` is the
//        browser twin (nothing supported). Only on an explicit tap, never in the background. A file from the Mac is
//        written to the cache folder, offered to the person (share sheet on iOS, a folder they pick on Android) and
//        deleted afterwards; an image goes to the phone's clipboard. Names and contents are never logged.
// [PROTOCOL]: 变更时更新此头部，然后检查 ../CLAUDE.md（如存在）
import * as Clipboard from 'expo-clipboard';
import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import * as LegacyFileSystem from 'expo-file-system/legacy';
import { Platform, Share } from 'react-native';

import { RD_TRANSFER_LIMITS } from '@/contracts/host-v3';
import { base64Decode, base64Encode } from '@/lib/p2p-codec';
import { safeLocalName, type DownloadOffer, type DownloadSink, type UploadSource } from './transfer';

export const transferDeviceSupported = true;

const bytesSource = (bytes: Uint8Array, mime: string): UploadSource => ({
  size: bytes.length,
  mime,
  read: async (offset, length) => bytes.subarray(offset, Math.min(bytes.length, offset + length)),
});

/** The image on the phone's clipboard (PNG; a JPEG when the PNG is over the limit), or null when there is none. */
export async function readPhoneImage(): Promise<UploadSource | null> {
  if (!(await Clipboard.hasImageAsync())) return null;
  const png = await Clipboard.getImageAsync({ format: 'png' });
  if (!png) return null;
  let bytes = base64Decode(png.data.replace(/^data:[^,]*,/, ''));
  let mime = 'image/png';
  if (bytes.length > RD_TRANSFER_LIMITS.imageBytes) {
    const jpeg = await Clipboard.getImageAsync({ format: 'jpeg', jpegQuality: 0.85 });
    if (jpeg) {
      bytes = base64Decode(jpeg.data.replace(/^data:[^,]*,/, ''));
      mime = 'image/jpeg';
    }
  }
  return bytesSource(bytes, mime);
}

/** One file the person picks (copied into the cache for the length of the transfer), or null when they cancelled. */
export async function pickPhoneFile(): Promise<UploadSource | null> {
  const result = await DocumentPicker.getDocumentAsync({ type: '*/*', multiple: false, copyToCacheDirectory: true });
  const asset = result.canceled ? undefined : result.assets[0];
  if (!asset) return null;
  const file = new File(asset.uri);
  const size = asset.size ?? file.size ?? 0;
  let handle: ReturnType<File['open']> | null = null;
  const source: UploadSource = {
    size,
    name: asset.name,
    ...(asset.mimeType ? { mime: asset.mimeType } : null),
    read: async (offset, length) => {
      handle ??= file.open();
      handle.offset = offset;
      return handle.readBytes(length);
    },
    close: () => {
      try {
        handle?.close();
      } catch {
        // already closed
      }
      try {
        file.delete(); // the cache copy the picker made
      } catch {
        // gone already
      }
    },
  };
  return source;
}

/** Where what the Mac sends goes: an image to the phone's clipboard, a file to the cache and then to the person. */
export async function openSink(offer: DownloadOffer): Promise<DownloadSink> {
  return offer.kind === 'image' ? imageSink(offer) : fileSink(offer);
}

function imageSink(offer: DownloadOffer): DownloadSink {
  const bytes = new Uint8Array(offer.size);
  let at = 0;
  return {
    write(chunk) {
      bytes.set(chunk.subarray(0, Math.max(0, bytes.length - at)), at);
      at += chunk.length;
    },
    async finish() {
      await Clipboard.setImageAsync(base64Encode(bytes));
    },
    abort() {},
  };
}

function fileSink(offer: DownloadOffer): DownloadSink {
  const dir = new Directory(Paths.cache, 'rd-transfer');
  if (!dir.exists) dir.create({ intermediates: true });
  const file = new File(dir, safeLocalName(offer.name));
  if (file.exists) file.delete();
  file.create();
  const handle = file.open();
  const discard = () => {
    try {
      handle.close();
    } catch {
      // already closed
    }
    try {
      file.delete();
    } catch {
      // gone already
    }
  };
  return {
    write: (chunk) => handle.writeBytes(chunk),
    async finish() {
      handle.close();
      if (Platform.OS === 'android') {
        await saveToChosenFolder(file, offer);
        discard();
      } else {
        // The sheet stays up as long as the person likes: it must not hold the transfer open, and the copy goes on afterwards.
        void Share.share({ url: file.uri }).finally(discard);
      }
    },
    abort: discard,
  };
}

/** Android has no share-a-file in React Native: the person picks a folder (asked each time) and the file is written there. */
async function saveToChosenFolder(file: File, offer: DownloadOffer): Promise<void> {
  const saf = LegacyFileSystem.StorageAccessFramework;
  const granted = await saf.requestDirectoryPermissionsAsync();
  if (!granted.granted) throw new Error('cancelled');
  const target = await saf.createFileAsync(granted.directoryUri, safeLocalName(offer.name), offer.mime || 'application/octet-stream');
  await LegacyFileSystem.writeAsStringAsync(target, await file.base64(), { encoding: LegacyFileSystem.EncodingType.Base64 });
}
