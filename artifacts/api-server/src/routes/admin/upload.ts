import {
  Router,
  type Request,
  type Response,
  type NextFunction,
} from "express";
import multer, { MulterError } from "multer";
import { getAuthUser } from "./auth";
import {
  ObjectStorageService,
  UnsupportedImageError,
  ImageTooLargeError,
} from "../../lib/objectStorage";

const router = Router();
const objectStorageService = new ObjectStorageService();

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/**
 * Accept the raw file in memory. 25 MB comfortably covers modern phone photos
 * (incl. HEIC) before they are downscaled and re-encoded on the server.
 */
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
});

/**
 * Reject unauthenticated callers BEFORE multer buffers any bytes into memory —
 * otherwise anyone could force a 25 MB in-memory allocation per request and
 * exhaust RAM on the small production VPS.
 */
async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const user = await getAuthUser(req);
  if (!user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  res.locals.authUser = user;
  next();
}

/**
 * Run multer's single-file parser and translate its errors into structured
 * 4xx JSON responses (instead of a generic 500).
 */
function parseUpload(req: Request, res: Response, next: NextFunction) {
  upload.single("file")(req, res, (err: unknown) => {
    if (err instanceof MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        res.status(413).json({ error: "Файл слишком большой. Максимум 25 МБ." });
        return;
      }
      res.status(400).json({ error: "Не удалось обработать загрузку файла." });
      return;
    }
    if (err) {
      next(err);
      return;
    }
    next();
  });
}

/**
 * Extract the raw bytes from a base64 payload. The payload may be a full data
 * URL ("data:<mime>;base64,....") or a bare base64 string. The declared MIME is
 * intentionally ignored — the real format is detected from the bytes in
 * ObjectStorageService.saveObject, so a spoofed content type cannot smuggle in
 * an executable file.
 */
function parseImagePayload(input: string): Buffer {
  const match = input.match(/^data:[^;]+;base64,(.*)$/s);
  if (match) {
    return Buffer.from(match[1], "base64");
  }
  return Buffer.from(input, "base64");
}

function publicBaseUrl(req: Request): string {
  const proto = (req.headers["x-forwarded-proto"] as string)?.split(",")[0] || req.protocol;
  const host = (req.headers["x-forwarded-host"] as string)?.split(",")[0] || req.get("host");
  return `${proto}://${host}`;
}

/**
 * POST /admin/upload
 *
 * Two ways to send an image:
 *   - multipart/form-data with a "file" field (preferred — the browser streams
 *     the raw bytes, no fragile FileReader/base64 step on the client), or
 *   - JSON { image: "data:...;base64,..." } (kept for older/base64 callers).
 *
 * Either way the bytes are normalized to an optimized JPEG before storage.
 */
router.post(
  "/upload",
  requireAuth,
  parseUpload,
  async (req: Request, res: Response) => {
    const user = res.locals.authUser;
    try {
      let buffer: Buffer | null = null;

      if (req.file?.buffer && req.file.buffer.length > 0) {
        buffer = req.file.buffer;
      } else {
        const { image } = req.body ?? {};
        if (typeof image === "string" && image.length > 0) {
          buffer = parseImagePayload(image);
        }
      }

      if (!buffer || buffer.length === 0) {
        res.status(400).json({ error: "No image provided" });
        return;
      }

      const objectPath = await objectStorageService.saveObject(buffer);

      const path = `/api/storage${objectPath}`;
      const url = `${publicBaseUrl(req)}${path}`;
      res.json({ url, path });
    } catch (err) {
      if (err instanceof ImageTooLargeError) {
        res.status(413).json({
          error:
            "Изображение слишком большое по разрешению. Уменьшите размер фото и попробуйте снова.",
        });
        return;
      }
      if (err instanceof UnsupportedImageError) {
        res.status(400).json({
          error:
            "Файл не является изображением или повреждён. Загрузите фото в формате JPEG, PNG, WebP, HEIC, GIF или AVIF.",
        });
        return;
      }
      req.log.error(
        { err, userId: user?.id },
        "Image upload failed while saving object to storage",
      );
      res.status(500).json({ error: "Upload failed" });
    }
  },
);

export default router;
