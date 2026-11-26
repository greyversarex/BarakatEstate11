// SEO для публичного сайта (SPA): поисковикам отдаём index.html с заголовком,
// описанием, canonical и разметкой schema.org под конкретную страницу, плюс
// карта сайта со всеми опубликованными объявлениями.
//
// Caddy шлёт сюда все страницы сайта (не файлы): GET /api/seo/page,
// исходный адрес — в заголовке X-Seo-Uri. Карта сайта — GET /api/seo/sitemap.xml.
import { Router, type Request, type Response } from "express";
import { readFileSync } from "node:fs";
import { db, listingsTable, blogPostsTable } from "@workspace/db";
import { eq, desc, or } from "drizzle-orm";

const router = Router();

const SITE = (process.env.SITE_URL || "https://barakat-estate.tj").replace(/\/$/, "");
const TEMPLATE_PATH = process.env.WEB_INDEX_HTML || "/app/web/index.html";
const BRAND = "Barakat Estate";
const DEFAULT_IMAGE = `${SITE}/opengraph.jpg`;
const PHONE = "+992201077771";
const SOCIALS = [
  "https://t.me/barakatestate",
  "https://www.instagram.com/barakat.estatee",
  "https://youtube.com/@barakat.estatee",
  "https://www.tiktok.com/@barakat.estatee",
];

// ---------- шаблон ----------
let template: string | null = null;
function getTemplate(): string | null {
  if (template) return template;
  try {
    template = readFileSync(TEMPLATE_PATH, "utf8");
  } catch {
    template = null;
  }
  return template;
}

// ---------- кэш объявлений (для списков и карты сайта) ----------
type Listing = typeof listingsTable.$inferSelect;
let cache: { at: number; rows: Listing[] } | null = null;
async function publishedListings(): Promise<Listing[]> {
  if (cache && Date.now() - cache.at < 5 * 60 * 1000) return cache.rows;
  const rows = await db.select().from(listingsTable).orderBy(desc(listingsTable.createdAt));
  const published = rows.filter((l) => l.status === "published");
  cache = { at: Date.now(), rows: published };
  return published;
}

// ---------- утилиты ----------
const esc = (s: unknown) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  if (t.length <= n) return t;
  const cut = t.slice(0, n);
  const sp = cut.lastIndexOf(" ");
  return (sp > n * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,.;:–—-]+$/, "") + "…";
};

const money = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");

const cleanTitle = (t: string) => {
  const s = t.replace(/[«»"“”]/g, "").replace(/\s+/g, " ").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : "Объект недвижимости";
};

const DEAL_RU: Record<string, string> = { sale: "Продажа", rent: "Аренда" };
// сайт открывает объявление по slug (см. mapAdminListing в aura-source.js: id = item.slug || …)
const listingKey = (l: Listing) => l.slug || l.id;
const listingUrl = (l: Listing) => `${SITE}/property?id=${encodeURIComponent(listingKey(l))}`;
const absImage = (src: string) => (!src ? DEFAULT_IMAGE : src.startsWith("http") ? src : `${SITE}${src.startsWith("/") ? "" : "/"}${src}`);

// ---------- фильтры-посадочные /listings?… ----------
const LANDING: Record<string, Record<string, { title: string; h1: string; lead: string }>> = {
  deal: {
    "Продажа": { title: "Продажа квартир и недвижимости в Душанбе", h1: "Продажа недвижимости в Душанбе", lead: "Купить квартиру, дом или коммерческую недвижимость в Душанбе" },
    "Аренда": { title: "Аренда квартир в Душанбе", h1: "Аренда недвижимости в Душанбе", lead: "Снять квартиру или дом в Душанбе" },
  },
  type: {
    "Квартира": { title: "Квартиры в Душанбе — купить или снять", h1: "Квартиры в Душанбе", lead: "Квартиры в Душанбе на продажу и в аренду" },
    "Новостройки": { title: "Квартиры в новостройках Душанбе", h1: "Новостройки Душанбе", lead: "Квартиры в новостройках Душанбе" },
    "Вторичка": { title: "Вторичное жильё в Душанбе", h1: "Вторичное жильё в Душанбе", lead: "Квартиры на вторичном рынке Душанбе" },
    "Земельные участки": { title: "Земельные участки в Душанбе", h1: "Земельные участки в Душанбе", lead: "Земельные участки в Душанбе" },
    "Дом": { title: "Дома в Душанбе", h1: "Дома в Душанбе", lead: "Частные дома в Душанбе" },
    "Коммерческая": { title: "Коммерческая недвижимость в Душанбе", h1: "Коммерческая недвижимость в Душанбе", lead: "Коммерческая недвижимость в Душанбе" },
    "Котлован": { title: "Квартиры на стадии котлована в Душанбе", h1: "Квартиры на стадии котлована", lead: "Квартиры на стадии котлована в Душанбе" },
  },
  district: {},
};
const LANDING_FIELD: Record<string, keyof Listing> = { deal: "dealType", type: "propertyType", district: "district" };
const DEAL_KEY: Record<string, string> = { "Продажа": "sale", "Аренда": "rent" };

function districtLanding(d: string) {
  const where = d === "Центр" ? "в центре Душанбе" : `в районе ${d}, Душанбе`;
  return { title: `Недвижимость ${where}`, h1: `Недвижимость ${where}`, lead: `Квартиры и недвижимость ${where}` };
}

function matchesLanding(l: Listing, key: string, value: string) {
  if (key === "deal") return l.dealType === DEAL_KEY[value];
  return String(l[LANDING_FIELD[key]] ?? "") === value;
}

// ---------- статичные страницы ----------
interface PageMeta {
  status?: number;
  title: string;
  description: string;
  canonical?: string; // путь+query, без домена
  noindex?: boolean;
  image?: string;
  h1?: string;
  bodyHtml?: string;
  jsonLd?: object[];
}

const SERVICES: Record<string, { name: string; description: string }> = {
  "/buy-property": { name: "Срочный выкуп недвижимости", description: "Быстро оцениваем объект, согласуем понятные условия и сопровождаем сделку до безопасного расчета." },
  "/repair": { name: "Ремонт под ключ", description: "Организуем ремонт от замера и сметы до финального декора, чтобы объект был готов к продаже, аренде или заселению." },
  "/putty": { name: "Шпаклевка в подарок", description: "При покупке жилья через Barakat Estate мы организуем шпаклевку стен вашего нового дома бесплатно: с понятными условиями, проверенными мастерами и контролем результата." },
  "/design": { name: "Дизайнерские услуги", description: "Разрабатываем планировки, 3D-визуализации и визуальную концепцию, которая помогает объекту выглядеть дороже." },
  "/cleaning": { name: "Клининговые услуги", description: "Подготовим квартиру, дом или коммерческое помещение к продаже, аренде, фотосъемке или заселению." },
  "/document-registration": { name: "Оформление документов", description: "Помогаем подготовить, проверить и оформить документы для сделки с недвижимостью. Законно, понятно и под ключ." },
};

const HOME_DESCRIPTION =
  "Barakat Estate — продажа и аренда недвижимости в Душанбе: квартиры, новостройки, дома и коммерческие объекты. Проверенные объявления, удобный поиск и карта объектов.";

const NAV: [string, string][] = [
  ["/", "Главная"],
  ["/listings", "Объявления"],
  ["/listings?deal=Продажа", "Продажа недвижимости в Душанбе"],
  ["/listings?deal=Аренда", "Аренда квартир в Душанбе"],
  ["/listings?type=Новостройки", "Новостройки Душанбе"],
  ["/map", "Карта объектов"],
  ["/services", "Услуги"],
  ["/team", "Сотрудники"],
  ["/about", "О компании"],
  ...Object.entries(SERVICES).map(([p, s]) => [p, s.name] as [string, string]),
];

const orgJsonLd = () => ({
  "@context": "https://schema.org",
  "@type": "RealEstateAgent",
  name: BRAND,
  url: `${SITE}/`,
  logo: `${SITE}/apple-touch-icon.png`,
  image: DEFAULT_IMAGE,
  telephone: PHONE,
  areaServed: { "@type": "City", name: "Душанбе" },
  address: { "@type": "PostalAddress", addressLocality: "Душанбе", addressCountry: "TJ" },
  sameAs: SOCIALS,
});

function listingLinks(rows: Listing[], limit: number) {
  return (
    "<ul>" +
    rows
      .slice(0, limit)
      .map((l) => `<li><a href="/property?id=${esc(encodeURIComponent(listingKey(l)))}">${esc(cleanTitle(l.title))} — ${esc(l.district)}, ${money(l.price)} сомони</a></li>`)
      .join("") +
    "</ul>"
  );
}

function listingFacts(l: Listing): string[] {
  const f: string[] = [];
  if (DEAL_RU[l.dealType]) f.push(DEAL_RU[l.dealType]);
  if (l.propertyType) f.push(l.propertyType);
  if (l.rooms) f.push(`${l.rooms}-комн.`);
  if (l.area) f.push(`${l.area} м²`);
  if (l.floor) f.push(l.totalFloors ? `этаж ${l.floor}/${l.totalFloors}` : `этаж ${l.floor}`);
  if (l.district) f.push(l.district === "Центр" ? "центр Душанбе" : `район ${l.district}`);
  return f;
}

async function metaFor(pathname: string, query: URLSearchParams): Promise<PageMeta> {
  // объявление
  if (pathname === "/property") {
    const id = query.get("id") || "";
    const rows = id ? await db.select().from(listingsTable).where(or(eq(listingsTable.slug, id), eq(listingsTable.id, id))).limit(1) : [];
    const l = rows[0];
    if (!l || l.status !== "published") {
      return { status: 404, noindex: true, title: `Объявление не найдено — ${BRAND}`, description: "Объявление снято с публикации или не существует." };
    }
    const facts = listingFacts(l);
    const title = `${cleanTitle(l.title)} — ${l.district === "Центр" ? "центр" : l.district}, Душанбе, ${money(l.price)} сомони`;
    const description = clip(`${facts.join(", ")}, Душанбе. Цена ${money(l.price)} сомони. ${l.description || ""}`, 200);
    const url = listingUrl(l);
    const gallery = String(l.gallery || "").split(/[\n,]+/).map((s) => s.trim());
    const images = [...new Set([l.mainImage, ...gallery].filter(Boolean))].slice(0, 6).map(absImage);
    return {
      title: `${title} | ${BRAND}`,
      description,
      canonical: `/property?id=${encodeURIComponent(listingKey(l))}`,
      image: images[0] || DEFAULT_IMAGE,
      h1: cleanTitle(l.title),
      bodyHtml:
        `<p>${esc(facts.join(" · "))}</p><p>Цена: ${money(l.price)} сомони</p>` +
        (l.address ? `<p>Адрес: ${esc(l.address)}</p>` : "") +
        (l.description ? `<p>${esc(l.description)}</p>` : "") +
        `<p><a href="/listings">Все объявления о недвижимости в Душанбе</a></p>`,
      jsonLd: [
        {
          "@context": "https://schema.org",
          "@type": "RealEstateListing",
          name: cleanTitle(l.title),
          url,
          description,
          image: images.length ? images : undefined,
          datePosted: l.createdAt?.toISOString?.(),
          offers: { "@type": "Offer", price: l.price, priceCurrency: l.currency || "TJS", url },
        },
        {
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "Главная", item: `${SITE}/` },
            { "@type": "ListItem", position: 2, name: "Объявления", item: `${SITE}/listings` },
            { "@type": "ListItem", position: 3, name: cleanTitle(l.title), item: url },
          ],
        },
      ],
    };
  }

  if (pathname === "/listings") {
    const all = await publishedListings();
    for (const key of ["deal", "type", "district"]) {
      const value = query.get(key);
      if (!value) continue;
      const info = key === "district" ? districtLanding(value) : LANDING[key][value];
      const rows = all.filter((l) => matchesLanding(l, key, value));
      if (!info || rows.length === 0) break; // неизвестный фильтр → обычная /listings
      return {
        title: `${info.title} — ${rows.length} объявлений | ${BRAND}`,
        description: `${info.lead}: ${rows.length} актуальных объявлений с фото, ценами и картой. ${BRAND} — агентство недвижимости в Душанбе.`,
        canonical: `/listings?${key}=${encodeURIComponent(value)}`,
        h1: info.h1,
        bodyHtml: listingLinks(rows, 60),
      };
    }
    return {
      title: `Недвижимость в Душанбе — ${all.length} объявлений о продаже и аренде | ${BRAND}`,
      description: `Продажа и аренда квартир, новостроек, домов и коммерческой недвижимости в Душанбе: ${all.length} актуальных объявлений с фото, ценами и картой.`,
      canonical: "/listings",
      h1: "Объявления о недвижимости в Душанбе",
      bodyHtml: listingLinks(all, 60),
    };
  }

  if (pathname === "/") {
    const all = await publishedListings();
    return {
      title: `${BRAND} — недвижимость в Душанбе: продажа и аренда квартир`,
      description: HOME_DESCRIPTION,
      canonical: "/",
      h1: "Недвижимость в Душанбе — продажа и аренда квартир",
      bodyHtml: `<p>${esc(HOME_DESCRIPTION)}</p>` + listingLinks(all, 30),
      jsonLd: [
        orgJsonLd(),
        { "@context": "https://schema.org", "@type": "WebSite", name: BRAND, url: `${SITE}/`, inLanguage: "ru" },
      ],
    };
  }

  const simple: Record<string, Omit<PageMeta, "canonical">> = {
    "/map": {
      title: `Недвижимость Душанбе на карте — квартиры и дома | ${BRAND}`,
      description: "Все объекты Barakat Estate на карте Душанбе: квартиры, новостройки и дома по районам Сино, Шохмансур, Фирдавси, Исмоили Сомони и в центре.",
      h1: "Недвижимость Душанбе на карте",
    },
    "/services": {
      title: `Услуги агентства недвижимости в Душанбе | ${BRAND}`,
      description: "Срочный выкуп недвижимости, ремонт под ключ, дизайн интерьера, клининг и оформление документов для сделок с недвижимостью в Душанбе.",
      h1: "Услуги Barakat Estate",
    },
    "/team": {
      title: `Риелторы и сотрудники ${BRAND} — агентство недвижимости в Душанбе`,
      description: "Команда агентства недвижимости Barakat Estate в Душанбе: риелторы, которые помогут купить, продать или снять квартиру.",
      h1: "Сотрудники Barakat Estate",
    },
    "/about": {
      title: `О компании ${BRAND} — агентство недвижимости в Душанбе`,
      description: "Barakat Estate — агентство недвижимости в Душанбе: продажа и аренда квартир, новостроек, домов и коммерческих объектов.",
      h1: "О компании Barakat Estate",
      jsonLd: [orgJsonLd()],
    },
    "/blog": {
      title: `Блог о недвижимости в Душанбе | ${BRAND}`,
      description: "Статьи и советы Barakat Estate о покупке, продаже и аренде недвижимости в Душанбе.",
      h1: "Блог Barakat Estate",
    },
    "/favorites": { title: `Избранное — ${BRAND}`, description: HOME_DESCRIPTION, noindex: true },
    "/profile": { title: `Профиль — ${BRAND}`, description: HOME_DESCRIPTION, noindex: true },
  };
  if (simple[pathname]) return { ...simple[pathname], canonical: pathname };

  if (SERVICES[pathname]) {
    const s = SERVICES[pathname];
    return {
      title: `${s.name} в Душанбе | ${BRAND}`,
      description: s.description,
      canonical: pathname,
      h1: s.name,
      bodyHtml: `<p>${esc(s.description)}</p>`,
      jsonLd: [
        {
          "@context": "https://schema.org",
          "@type": "Service",
          name: s.name,
          description: s.description,
          areaServed: { "@type": "City", name: "Душанбе" },
          provider: { "@type": "RealEstateAgent", name: BRAND, url: `${SITE}/` },
        },
      ],
    };
  }

  const blog = pathname.match(/^\/blog\/([^/]+)$/);
  if (blog) {
    const slug = decodeURIComponent(blog[1]);
    const rows = await db.select().from(blogPostsTable).where(eq(blogPostsTable.slug, slug)).limit(1);
    const p = rows[0];
    if (p && p.status === "published") {
      return {
        title: `${p.title} | ${BRAND}`,
        description: clip(p.excerpt || p.content || p.title, 200),
        canonical: `/blog/${encodeURIComponent(slug)}`,
        h1: p.title,
        bodyHtml: `<p>${esc(clip(p.content || p.excerpt || "", 1500))}</p>`,
      };
    }
  }

  return { status: 404, noindex: true, title: `Страница не найдена — ${BRAND}`, description: HOME_DESCRIPTION };
}

function render(tpl: string, m: PageMeta): string {
  const canonicalUrl = m.canonical ? `${SITE}${m.canonical}` : "";
  const image = m.image || DEFAULT_IMAGE;
  let html = tpl
    .replace(/<title>[\s\S]*?<\/title>\s*/i, "")
    .replace(/<meta\s+name="(description|robots|twitter:[a-z:]+)"[^>]*>\s*/gi, "")
    .replace(/<meta\s+property="og:[a-z:]+"[^>]*>\s*/gi, "")
    .replace(/<link\s+rel="canonical"[^>]*>\s*/gi, "");

  const head = [
    `<title>${esc(m.title)}</title>`,
    `<meta name="description" content="${esc(m.description)}" />`,
    `<meta name="robots" content="${m.noindex ? "noindex, follow" : "index, follow, max-image-preview:large"}" />`,
    canonicalUrl ? `<link rel="canonical" href="${esc(canonicalUrl)}" />` : "",
    `<meta property="og:site_name" content="${BRAND}" />`,
    `<meta property="og:locale" content="ru_RU" />`,
    `<meta property="og:type" content="website" />`,
    canonicalUrl ? `<meta property="og:url" content="${esc(canonicalUrl)}" />` : "",
    `<meta property="og:title" content="${esc(m.title)}" />`,
    `<meta property="og:description" content="${esc(m.description)}" />`,
    `<meta property="og:image" content="${esc(image)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${esc(m.title)}" />`,
    `<meta name="twitter:description" content="${esc(m.description)}" />`,
    `<meta name="twitter:image" content="${esc(image)}" />`,
    ...(m.jsonLd || []).map((j) => `<script type="application/ld+json">${JSON.stringify(j).replace(/</g, "\\u003c")}</script>`),
  ]
    .filter(Boolean)
    .join("\n    ");
  html = html.replace(/<\/head>/i, `    ${head}\n  </head>`);

  // Текст для поисковиков и браузеров без JS. React при загрузке рисует страницу
  // в #root, а <noscript> обычным посетителям не показывается.
  const nav = NAV.map(([href, label]) => `<a href="${esc(href)}">${esc(label)}</a>`).join(" · ");
  const noscript =
    `<noscript><div style="max-width:960px;margin:24px auto;padding:0 16px;font-family:sans-serif;color:#2b2118">` +
    `<h1>${esc(m.h1 || m.title)}</h1>${m.bodyHtml || `<p>${esc(m.description)}</p>`}` +
    `<nav><p>${nav}</p></nav><p>${BRAND}, Душанбе. Телефон: <a href="tel:${PHONE}">${PHONE}</a></p></div></noscript>`;
  html = html.replace(/<div id="root"><\/div>/, `<div id="root"></div>\n    ${noscript}`);
  return html;
}

router.get("/seo/page", async (req: Request, res: Response) => {
  const tpl = getTemplate();
  if (!tpl) {
    // нет шаблона → Caddy по 502 отдаст обычный index.html
    res.status(502).send("seo template missing");
    return;
  }
  const raw = String(req.get("x-seo-uri") || "/");
  let url: URL;
  try {
    url = new URL(raw, SITE);
  } catch {
    url = new URL("/", SITE);
  }
  let pathname = url.pathname;
  try {
    pathname = decodeURI(pathname);
  } catch {
    /* оставляем как есть */
  }

  // /listings/ → /listings (у SPA такие адреса не совпадают с маршрутами)
  if (pathname.length > 1 && pathname.endsWith("/")) {
    res.redirect(301, url.pathname.replace(/\/+$/, "") + url.search);
    return;
  }

  try {
    const meta = await metaFor(pathname, url.searchParams);
    res.status(meta.status || 200);
    res.set("Content-Type", "text/html; charset=utf-8");
    res.set("Cache-Control", "no-cache");
    res.send(render(tpl, meta));
  } catch (err) {
    req.log.error({ err, uri: raw }, "seo render failed");
    res.status(200).set("Content-Type", "text/html; charset=utf-8").send(tpl);
  }
});

router.get("/seo/sitemap.xml", async (req: Request, res: Response) => {
  try {
    const all = await publishedListings();
    const day = (d?: Date | null) => (d ? new Date(d).toISOString().slice(0, 10) : undefined);
    const newest = day(all.reduce<Date | null>((m, l) => (!m || l.updatedAt > m ? l.updatedAt : m), null));
    const urls: { loc: string; lastmod?: string; priority: string }[] = [];
    urls.push({ loc: `${SITE}/`, lastmod: newest, priority: "1.0" });
    urls.push({ loc: `${SITE}/listings`, lastmod: newest, priority: "0.9" });
    for (const key of ["deal", "type"] as const) {
      for (const value of Object.keys(LANDING[key])) {
        if (all.some((l) => matchesLanding(l, key, value))) urls.push({ loc: `${SITE}/listings?${key}=${encodeURIComponent(value)}`, lastmod: newest, priority: "0.8" });
      }
    }
    for (const d of [...new Set(all.map((l) => l.district).filter(Boolean))]) {
      urls.push({ loc: `${SITE}/listings?district=${encodeURIComponent(d)}`, lastmod: newest, priority: "0.8" });
    }
    for (const p of ["/map", "/services", "/team", "/about", ...Object.keys(SERVICES)]) urls.push({ loc: `${SITE}${p}`, priority: "0.6" });
    const posts = (await db.select().from(blogPostsTable).where(eq(blogPostsTable.status, "published"))) || [];
    if (posts.length) urls.push({ loc: `${SITE}/blog`, priority: "0.5" });
    for (const p of posts) urls.push({ loc: `${SITE}/blog/${encodeURIComponent(p.slug)}`, lastmod: day(p.updatedAt), priority: "0.5" });
    for (const l of all) urls.push({ loc: listingUrl(l), lastmod: day(l.updatedAt), priority: "0.7" });

    const xml =
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
      urls.map((u) => `  <url><loc>${esc(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ""}<priority>${u.priority}</priority></url>`).join("\n") +
      `\n</urlset>\n`;
    res.set("Content-Type", "application/xml; charset=utf-8");
    res.set("Cache-Control", "public, max-age=600");
    res.send(xml);
  } catch (err) {
    req.log.error({ err }, "sitemap failed");
    res.status(500).send("sitemap error");
  }
});

export default router;
