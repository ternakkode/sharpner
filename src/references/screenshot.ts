import { maxImageLength, maxImageSide } from "../../shared/references";

export const imageTypes = ["image/png", "image/jpeg", "image/webp"];

export async function screenshot(file: File): Promise<string> {
  if (!imageTypes.includes(file.type) || file.size > 10 * 1024 * 1024)
    throw new Error("Choose a PNG, JPEG or WebP up to 10 MB.");

  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error("Couldn’t read this screenshot. Try another image.");
  });

  try {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");

    if (!context) throw new Error("Couldn’t resize this screenshot.");

    const longest = Math.max(bitmap.width, bitmap.height);

    for (let side = Math.min(maxImageSide, longest); side > 0; side = Math.floor(side * 0.75)) {
      canvas.width = Math.max(1, Math.round((bitmap.width * side) / longest));
      canvas.height = Math.max(1, Math.round((bitmap.height * side) / longest));
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

      const image = canvas.toDataURL("image/png").split(",")[1];

      if (image && image.length <= maxImageLength) return image;
    }

    throw new Error("Try a smaller screenshot.");
  } finally {
    bitmap.close();
  }
}
