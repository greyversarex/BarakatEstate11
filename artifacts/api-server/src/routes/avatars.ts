// Фото продавца в объявлениях хранится в базе как data:image/...;base64 и
// раньше уходило внутри КАЖДОГО объявления в /api/listings (2,5 МБ из 3,6 МБ).
// Теперь в списке вместо картинки — короткая ссылка /api/avatars/<хеш>.<ext>,
// а сама картинка отдаётся отдельно и кэшируется браузером.
import { Router, type Request, type Response } from "express";
import { createHash } from "node:crypto";
import { db, listingsTable } from "@workspace/db";

const router = Router();

const store = new Map<string, { type: string; body: Buffer }>();

function parseDataUrl(s: string): { type: string; body: Buffer } | null {
  const m = /^data:([a-z0-9.+/-]+);base64,(.+)$/is.exec(s);
  if (!m) return null;
  try {
    return { type: m[1].toLowerCase(), body: Buffer.from(m[2], "base64") };
  } catch {
    return null;
  }
}

function keyFor(dataUrl: string): string | null {
  const parsed = parseDataUrl(dataUrl);
  if (!parsed) return null;
  const ext = parsed.type.split("/")[1]?.replace("jpeg", "jpg").replace(/[^a-z0-9]/g, "") || "img";
  const key = `${createHash("sha1").update(dataUrl).digest("hex").slice(0, 20)}.${ext}`;
  if (!store.has(key)) store.set(key, parsed);
  return key;
}

/** Заменяет встроенное фото продавца ссылкой. Остальные поля не трогает. */
export function slimListing<T extends { sellerAvatar?: string | null }>(l: T): T {
  const a = l.sellerAvatar;
  if (typeof a === "string" && a.startsWith("data:")) {
    const key = keyFor(a);
    if (key) return { ...l, sellerAvatar: `/api/avatars/${key}` };
  }
  return l;
}

router.get("/avatars/:file", async (req: Request, res: Response) => {
  const file = String(req.params.file);
  let item = store.get(file);
  if (!item) {
    // после перезапуска сервера кэш пуст — собираем заново из базы
    try {
      const rows = await db.select({ a: listingsTable.sellerAvatar }).from(listingsTable);
      for (const r of rows) if (r.a && r.a.startsWith("data:")) keyFor(r.a);
      item = store.get(file);
    } catch (err) {
      req.log.error({ err }, "avatar lookup failed");
    }
  }
  if (!item) {
    res.status(404).end();
    return;
  }
  res.set("Content-Type", item.type);
  // имя файла = хеш содержимого, поэтому можно кэшировать надолго
  res.set("Cache-Control", "public, max-age=31536000, immutable");
  res.send(item.body);
});

export default router;
