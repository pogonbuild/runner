const storedPrefix = /^[\w-]{6}(?:\.(\d{1,5})x(\d{1,5}))?-/;
const sizeHeader = /^(\d{1,5})x(\d{1,5})$/;

export type ImageSize = { readonly width: number; readonly height: number };

function sized(width: number, height: number): ImageSize | null {
  return width > 0 && height > 0 ? { width, height } : null;
}

export function shownAttachmentName(name: string) {
  return name.replace(storedPrefix, "") || name;
}

const attachedImage =
  /(?:^|\/)attachments\/[\w-]{6}(?:\.\d{1,5}x\d{1,5})?-[\w.-]*\.(?:png|jpe?g|gif|webp|heic)$/i;

export function isAttachedImage(path: string) {
  return attachedImage.test(path);
}

export function storedImageSize(path: string): ImageSize | null {
  const match = storedPrefix.exec(path.slice(path.lastIndexOf("/") + 1));
  return match ? sized(Number(match[1]), Number(match[2])) : null;
}

export function imageSizeHeader(size: ImageSize) {
  return `${Math.round(size.width)}x${Math.round(size.height)}`;
}

export function imageSizeTag(header: string | null | undefined) {
  const match = sizeHeader.exec(header?.trim() ?? "");
  const size = match ? sized(Number(match[1]), Number(match[2])) : null;
  return size ? `.${size.width}x${size.height}` : "";
}
