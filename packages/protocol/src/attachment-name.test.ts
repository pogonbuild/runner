import { describe, expect, test } from "vite-plus/test";
import {
  imageSizeHeader,
  imageSizeTag,
  isAttachedImage,
  shownAttachmentName,
  storedImageSize,
} from "./attachment-name";

describe("attachment names", () => {
  test("hide the token and the image size", () => {
    expect(shownAttachmentName("wlNbCN-invoice.png")).toBe("invoice.png");
    expect(shownAttachmentName("wl-bCN.1440x900-invoice.png")).toBe(
      "invoice.png",
    );
    expect(shownAttachmentName("1440x900-invoice.png")).toBe(
      "1440x900-invoice.png",
    );
  });

  test("read the image size from a stored path", () => {
    expect(
      storedImageSize("pogon://attachments/t1/wlNbCN.1440x900-shot.png"),
    ).toEqual({ width: 1440, height: 900 });
    expect(
      storedImageSize("/home/pogon/tasks/t1/attachments/wlNbCN-shot.png"),
    ).toBeNull();
    expect(storedImageSize("wlNbCN.0x900-shot.png")).toBeNull();
  });

  test("tag only a well formed size", () => {
    expect(imageSizeTag("1440x900")).toBe(".1440x900");
    expect(imageSizeTag(imageSizeHeader({ width: 1439.6, height: 900 }))).toBe(
      ".1440x900",
    );
    expect(imageSizeTag("0x900")).toBe("");
    expect(imageSizeTag("123456x9")).toBe("");
    expect(imageSizeTag("../x")).toBe("");
    expect(imageSizeTag(undefined)).toBe("");
  });
});

describe("attached images", () => {
  test("knows an image the person sent from any other file", () => {
    expect(
      isAttachedImage(
        "/Users/pogi/.pogon/tasks/t1/attachments/EHY9px.3440x1282-image.png",
      ),
    ).toBe(true);
    expect(isAttachedImage("attachments/Ab3_x9-screen.JPG")).toBe(true);
    expect(isAttachedImage("attachments/EHY9px-invoice.pdf")).toBe(false);
    expect(isAttachedImage("src/attachments/logo.png")).toBe(false);
    expect(isAttachedImage("public/EHY9px.3440x1282-image.png")).toBe(false);
  });
});
