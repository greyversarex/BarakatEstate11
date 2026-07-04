import { createReadStream, existsSync } from "fs";
import { mkdir, writeFile, stat } from "fs/promises";
import { randomUUID } from "crypto";
import path from "path";
import sharp from "sharp";

// Bound sharp's memory footprint for the 1 GB production VPS. By default libvips
// keeps decoded images in an in-memory cache and runs one worker thread per CPU
// core, so a single listing save that processes several photos in a row (and
// iPhone HEIC/HEVC frames are far heavier to decode than JPEG) can spike peak
// RAM past the box's limit. The kernel then OOM-kills the API container, the
// request's connection is reset, and the browser surfaces it as "Failed to
// fetch". Disabling the cache and pinning concurrency to 1 trades a little
// throughput for a hard, predictable memory ceiling.
sharp.cache(false);
sharp.concurrency(1);

export class ObjectNotFoundError extends Error {
  constructor() {
    super("Object not found");
    this.name = "ObjectNotFoundError";
    Object.setPrototypeOf(this, ObjectNotFoundError.prototype);
  }
}

export class UnsupportedImageError extends Error {
  constructor(message = "Unsupported image format") {
    super(message);
    this.name = "UnsupportedImageError";
    Object.setPrototypeOf(this, UnsupportedImageError.prototype);
  }
}

export class ImageTooLargeError extends Error {
  constructor(message = "Image has too many pixels") {
    super(message);
    this.name = "ImageTooLargeError";
    Object.setPrototypeOf(this, ImageTooLargeError.prototype);
  }
}

/**
 * Extensions we are willing to serve, mapped to their content type. SVG is
 * intentionally excluded: it can embed inline <script>, and served from our own
 * origin that becomes a stored-XSS vector (an uploaded SVG opened by an admin
 * could steal their session). Only raster formats are allowed.
 */
const EXT_TO_CONTENT_TYPE: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
};

/**
 * Longest edge (px) for stored images. Anything larger is scaled down so we
 * never persist multi-megapixel phone originals — this keeps files small and
 * pages fast without a visible quality loss for property photos.
 */
const MAX_IMAGE_DIMENSION = 1920;

/** JPEG quality used for the normalized output. */
const JPEG_QUALITY = 82;

/**
 * Hard cap on the decoded pixel count. A small (on-the-wire) file can decode
 * into an enormous bitmap ("decompression bomb"); on a 1 GB VPS that can OOM
 * the process. 40 MP comfortably covers phone and DSLR photos while keeping the
 * raw decode buffer bounded (~160 MB at 4 bytes/px).
 */
const MAX_INPUT_PIXELS = 40_000_000;

/**
 * Normalize an arbitrary uploaded image into a web-optimized JPEG.
 *
 * sharp (libvips) decodes anything we realistically receive — JPEG, PNG, WebP,
 * GIF, AVIF, TIFF, BMP and iPhone HEIC/HEIF — so users can upload "any photo".
 * We then:
 *   - honor the EXIF orientation flag (so portrait phone shots aren't sideways)
 *     and drop all other metadata (privacy + smaller files),
 *   - downscale to MAX_IMAGE_DIMENSION on the longest edge,
 *   - re-encode as a progressive mozjpeg JPEG.
 *
 * SVG is rejected on purpose: it can embed <script>, and serving it from our
 * own origin would be a stored-XSS vector. Everything else becomes a flat
 * raster JPEG, which cannot carry active content.
 *
 * Throws UnsupportedImageError when the bytes are not a decodable raster image.
 */
async function normalizeImage(buffer: Buffer): Promise<Buffer> {
  // Read the header only (cheap, does not decode pixels) so we can reject
  // unsupported or oversized images with a clear, specific error message.
  try {
    const metadata = await sharp(buffer).metadata();
    if (!metadata.format || metadata.format === "svg") {
      throw new UnsupportedImageError();
    }
    const pixels = (metadata.width ?? 0) * (metadata.height ?? 0);
    if (pixels > MAX_INPUT_PIXELS) {
      throw new ImageTooLargeError();
    }
  } catch (err) {
    if (err instanceof UnsupportedImageError) throw err;
    if (err instanceof ImageTooLargeError) throw err;
    throw new UnsupportedImageError();
  }

  try {
    // limitInputPixels is a backstop for a lying/crafted header: it bounds the
    // full decode regardless of what the header claimed above.
    return await sharp(buffer, {
      failOn: "error",
      limitInputPixels: MAX_INPUT_PIXELS,
    })
      .rotate()
      .resize({
        width: MAX_IMAGE_DIMENSION,
        height: MAX_IMAGE_DIMENSION,
        fit: "inside",
        withoutEnlargement: true,
      })
      .jpeg({ quality: JPEG_QUALITY, progressive: true, mozjpeg: true })
      .toBuffer();
  } catch {
    throw new UnsupportedImageError();
  }
}

/**
 * Directory where uploaded objects live. Defaults to `<cwd>/data/uploads` for
 * local/dev; in production set UPLOAD_DIR to a path backed by a persistent
 * volume (see deploy/docker-compose.yml) so files survive container rebuilds.
 */
export function getUploadDir(): string {
  const configured = process.env.UPLOAD_DIR?.trim();
  if (configured) {
    return configured;
  }
  return path.resolve(process.cwd(), "data/uploads");
}

export interface StoredObject {
  absPath: string;
  contentType: string;
  size: number;
}

export class ObjectStorageService {
  /**
   * Persist an uploaded image to disk and return its public object path
   * (e.g. "/objects/<uuid>.jpg"). The bytes are decoded, orientation-corrected,
   * downscaled and re-encoded as an optimized JPEG regardless of the input
   * format; non-image content is rejected with UnsupportedImageError.
   */
  async saveObject(buffer: Buffer): Promise<string> {
    const optimized = await normalizeImage(buffer);
    const dir = getUploadDir();
    await mkdir(dir, { recursive: true });
    const filename = `${randomUUID()}.jpg`;
    await writeFile(path.join(dir, filename), optimized);
    return `/objects/${filename}`;
  }

  /**
   * Resolve a public object path ("/objects/<filename>") to an absolute path on
   * disk, guarding against path traversal. Throws ObjectNotFoundError when the
   * path is malformed or the file does not exist.
   */
  private resolveObjectPath(objectPath: string): string {
    if (!objectPath.startsWith("/objects/")) {
      throw new ObjectNotFoundError();
    }
    // path.basename strips any directory components, so "../../etc/passwd"
    // collapses to "passwd" and can never escape the upload directory.
    const filename = path.basename(objectPath.slice("/objects/".length));
    if (!filename || filename === "." || filename === "..") {
      throw new ObjectNotFoundError();
    }
    const absPath = path.join(getUploadDir(), filename);
    if (!existsSync(absPath)) {
      throw new ObjectNotFoundError();
    }
    return absPath;
  }

  async getObject(objectPath: string): Promise<StoredObject> {
    const absPath = this.resolveObjectPath(objectPath);
    const ext = path.extname(absPath).toLowerCase();
    const contentType = EXT_TO_CONTENT_TYPE[ext] ?? "application/octet-stream";
    const { size } = await stat(absPath);
    return { absPath, contentType, size };
  }

  createReadStream(absPath: string) {
    return createReadStream(absPath);
  }
}
