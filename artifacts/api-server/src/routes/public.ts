import { Router, type Request, type Response } from "express";
import { db } from "@workspace/db";
import { listingsTable, reviewsTable, adminUsersTable, siteSettingsTable, blogPostsTable } from "@workspace/db";
import { eq, desc, sql, or } from "drizzle-orm";
import { slimListing } from "./avatars";

const router = Router();

router.get("/listings", async (req: Request, res: Response) => {
  try {
    let query = db.select().from(listingsTable).orderBy(desc(listingsTable.createdAt));
    const rows = await query;
    const published = rows.filter(l => l.status === "published");
    const { featured, dealType, propertyType, district, minPrice, maxPrice, search } = req.query as Record<string, string>;
    let results = published;
    if (featured === "true") results = results.filter(l => l.isFeatured);
    if (dealType) results = results.filter(l => l.dealType === dealType);
    if (propertyType) results = results.filter(l => l.propertyType === propertyType);
    if (district) results = results.filter(l => l.district === district);
    if (minPrice) results = results.filter(l => l.price >= Number(minPrice));
    if (maxPrice) results = results.filter(l => l.price <= Number(maxPrice));
    if (search) {
      const q = search.toLowerCase();
      results = results.filter(l => l.title.toLowerCase().includes(q) || l.description.toLowerCase().includes(q) || l.address.toLowerCase().includes(q));
    }
    res.json(results.map(slimListing));
  } catch (err) {
    req.log.error({ err }, "Failed to list published listings");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/listings/:id", async (req: Request, res: Response) => {
  try {
    const rows = await db.select().from(listingsTable).where(eq(listingsTable.id, req.params.id)).limit(1);
    if (!rows[0] || rows[0].status !== "published") { res.status(404).json({ error: "Not found" }); return; }
    res.json(slimListing(rows[0]));
  } catch (err) {
    req.log.error({ err, id: req.params.id }, "Failed to fetch listing");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/listings/:id/view", async (req: Request, res: Response) => {
  try {
    const [updated] = await db
      .update(listingsTable)
      .set({ views: sql`${listingsTable.views} + 1` })
      .where(or(eq(listingsTable.id, req.params.id), eq(listingsTable.slug, req.params.id)))
      .returning({ views: listingsTable.views });
    if (!updated) { res.status(404).json({ error: "Not found" }); return; }
    res.json({ views: updated.views });
  } catch (err) {
    req.log.error({ err, id: req.params.id }, "Failed to increment listing views");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/blog", async (req: Request, res: Response) => {
  try {
    const rows = await db.select().from(blogPostsTable).where(eq(blogPostsTable.status, "published")).orderBy(desc(blogPostsTable.createdAt));
    res.json(rows);
  } catch (err) {
    req.log.error({ err }, "Failed to list blog posts");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/blog/:slug", async (req: Request, res: Response) => {
  try {
    const rows = await db.select().from(blogPostsTable).where(eq(blogPostsTable.slug, req.params.slug)).limit(1);
    if (!rows[0] || rows[0].status !== "published") { res.status(404).json({ error: "Not found" }); return; }
    res.json(rows[0]);
  } catch (err) {
    req.log.error({ err, slug: req.params.slug }, "Failed to fetch blog post");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/reviews", async (req: Request, res: Response) => {
  try {
    const rows = await db.select().from(reviewsTable).where(eq(reviewsTable.status, "approved")).orderBy(desc(reviewsTable.createdAt));
    res.json(rows);
  } catch (err) {
    req.log.error({ err }, "Failed to list approved reviews");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/reviews", async (req: Request, res: Response) => {
  try {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    const sellerId = typeof req.body?.sellerId === "string" && req.body.sellerId.trim() ? req.body.sellerId.trim() : null;
    if (!name || !text) {
      res.status(400).json({ error: "Имя и текст отзыва обязательны" });
      return;
    }
    const [created] = await db
      .insert(reviewsTable)
      .values({ name, text, sellerId, status: "pending" })
      .returning();
    res.status(201).json(created);
  } catch (err) {
    req.log.error({ err }, "Failed to create review");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/profile", async (req: Request, res: Response) => {
  try {
    const rows = await db.select().from(siteSettingsTable).where(eq(siteSettingsTable.key, "site_profile")).limit(1);
    if (!rows[0]) {
      res.json({ name: "Barakat Estate", description: "", phone: "", email: "", socials: {} });
      return;
    }
    res.json(JSON.parse(rows[0].value));
  } catch (err) {
    req.log.error({ err }, "Failed to fetch site profile");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/users", async (req: Request, res: Response) => {
  try {
    const rows = await db.select().from(adminUsersTable).orderBy(desc(adminUsersTable.createdAt));
    res.json(rows.map(({ passwordHash: _, ...u }) => u));
  } catch (err) {
    req.log.error({ err }, "Failed to list users");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
