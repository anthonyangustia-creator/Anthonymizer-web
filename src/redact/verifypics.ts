/** Read-back check for pictures in a saved .docx: nothing but the one grey placeholder image may be left in the package. */
import JSZip from "jszip";
import { GREY_PNG_B64, GREY_PNG_PATH } from "../files/docx";
import type { Leak } from "./verify";

const IMAGE_EXT = /\.(png|jpe?g|jfif|gif|bmp|tiff?|emf|wmf|svg|wdp|jxr|webp|heic|ico)$/i;
const OBJECT_DIR = /^(word\/)?(media|embeddings|charts|diagrams|activeX|ink)\//i;

export async function findDocxPictures(data: ArrayBuffer | Uint8Array): Promise<Leak[]> {
  const zip = await JSZip.loadAsync(data);
  const out: Leak[] = [];
  for (const name of Object.keys(zip.files)) {
    if (zip.files[name].dir) continue;
    if (name === GREY_PNG_PATH) {
      const grey = Uint8Array.from(atob(GREY_PNG_B64), (c) => c.charCodeAt(0));
      const got = await zip.file(name)!.async("uint8array");
      if (got.length !== grey.length || got.some((b, i) => b !== grey[i])) out.push(["a picture", name]);
    } else if (IMAGE_EXT.test(name) || OBJECT_DIR.test(name)) out.push(["a picture or embedded object", name]);
  }
  return out;
}
