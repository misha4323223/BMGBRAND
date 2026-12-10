import express, { type Express } from "express";
import { logError, logWarn } from "./logger";
import fs from "fs";
import path from "path";
import { getCachedLcpImageUrls, getCachedProductImageBySlug, getCachedProductMetaBySlug, getCachedProductSlugAlias, getCachedRatingByProductId, getCachedProductsByCategory, getCachedAllVisibleProducts, getCachedProductsForRecommendations, getCachedHeroData, getCachedArtistHeroImage, getCachedRawPageSettings, ensurePageSettingsCached } from "./storage";
import { groupFaqItems, normalizeFaqItems, type FaqItem } from "@shared/faq";

// Admin-editable SEO overrides (page_settings, pageName="seo").
// Ключи: "home", "category:<slug>". Читаем только из тёплого кэша.
function getSeoOverride(key: string): { title?: string; description?: string } {
  try {
    const seo = getCachedRawPageSettings("seo");
    const entry = seo?.[key];
    if (entry && typeof entry === "object") {
      const title = typeof entry.title === "string" && entry.title.trim() ? entry.title.trim() : undefined;
      const description = typeof entry.description === "string" && entry.description.trim() ? entry.description.trim() : undefined;
      return { title, description };
    }
  } catch { /* keep defaults */ }
  return {};
}
import { getRecommendationsSync } from "./recommendations";
import { CATEGORIES as SCHEMA_CATEGORIES, buildCategoryIndex, resolveProductCategoryPaths, sortProductCategoryPaths } from "../shared/schema";
import { buildProductJsonLd as buildAutoProductJsonLd } from "../shared/product-jsonld";
import { resolveBlogPostForSsr, parseBlogIndex, blogPageTitle, blogDescriptionFor, buildBlogPostJsonLd, buildBlogBreadcrumbJsonLd, type BlogPostForSsr } from "../shared/blog-post";
import { sanitizeHtmlBlock } from "./lib/product-utils";
import { artistRedirectTarget } from "./lib/artist-redirects";
import { knownCategorySlugs, legacyCategoryParamRedirect } from "./lib/catalog-paths";
import { isHiddenArtistSlug, resolveLegacyUrl } from "./lib/legacy-urls";

/**
 * SPA-роуты и префиксы, которые бот/человек должен получить как страницу, а не 404.
 * Должны покрывать все роуты client/src/App.tsx: иначе живой SPA-роут (например
 * `/care` или `/partner/<slug>`) отвечал 404 в production. Проверяется тестом
 * server/__tests__/static-routes.test.ts.
 */
export const KNOWN_STATIC_ROUTES = new Set([
  '/', '/products', '/cart', '/checkout', '/about', '/admin', '/verify-email', '/reset-password',
  '/profile', '/favorites', '/vacancies', '/faq', '/terms', '/privacy', '/links', '/care',
  '/concept', '/blog', '/wholesale', '/wholesale-register', '/wholesale-profile',
  '/order-success', '/order-failed', '/contacts', '/merch-na-zakaz', '/predrop/checkout',
  '/partner', '/partner/profile', '/partner/register', '/partner/login',
]);
export const KNOWN_STATIC_PREFIXES = [
  '/products/', '/wholesale/', '/gift-cards/', '/blog/', '/concept/', '/partner/',
  '/@', '/order-success/', '/order-failed/', '/track/', '/api/', '/assets/',
];

const SITE_NAME = "BOOOMERANGS";
const DEFAULT_TITLE = `Официальный сайт бренда Booomerangs | ${SITE_NAME}`;
const DEFAULT_DESC = "Российский бренд одежды с авторскими принтами — худи, футболки, носки и аксессуары. Доставка по всей России. Делаем вещи, которые носим сами.";

/**
 * Transliterated Cyrillic subcategory slugs → English canonical.
 * Regular (non-bot) users hitting /tolstovki get 301 → /hoodies.
 * Mirrors bot-ssr.ts CYRILLIC_TO_CANONICAL.
 */
const STATIC_CYRILLIC_TO_CANONICAL: Record<string, string> = {
  tolstovki:  "hoodies",
  svitshoty:  "sweatshirts",
  svitera:    "sweaters",
  futbolki:   "t-shirts",
  shorty:     "shorts",
  shapki:     "hats",
  sumki:      "bags",
};

/** Категория-level legacy slugs → /products/:category */
const STATIC_LEGACY_CATEGORY_MAP: Record<string, string> = {
  clothes:              "clothing",
  rasprodazha:          "sale",
  "rasprodazha-2":      "sale",
  "podarochnye-nabory": "merch",
};

/**
 * Устаревшие плоские URL → актуальная живая страница (301).
 * «Шапки» переехали в под-подкатегорию /products/accessories/headwear/hats,
 * а подкатегорий «Спортивные (40-45/34-39)» в носках больше нет.
 * Держать в паре с LEGACY_FLAT_REDIRECTS в server/bot-ssr.ts: и робот,
 * и человек должны одним переходом попадать на один и тот же живой URL.
 */
const STATIC_LEGACY_FLAT_REDIRECTS: Record<string, string> = {
  hats:                 "/products/accessories/headwear/hats",
  shapki:               "/products/accessories/headwear/hats",
  "sportivnye-40-45":   "/products/socks",
  "sportivnye-34-39-2": "/products/socks",
  "sportivnye-34-39":   "/products/socks",
};

/** English subcategory alias slugs for canonical/meta injection */
const SUBCATEGORY_ALIASES: Record<string, { catSlug: string; name: string }> = {
  hoodies:              { catSlug: "clothing",    name: "Толстовки" },
  sweatshirts:          { catSlug: "clothing",    name: "Свитшоты" },
  sweaters:             { catSlug: "clothing",    name: "Свитера" },
  "t-shirts":           { catSlug: "clothing",    name: "Футболки" },
  shorts:               { catSlug: "clothing",    name: "Шорты" },
  hats:                 { catSlug: "accessories", name: "Шапки" },
  bags:                 { catSlug: "accessories", name: "Сумки" },
  remni:                { catSlug: "accessories", name: "Ремни" },
  "sportivnye-40-45":   { catSlug: "socks",       name: "Спортивные носки (40-45)" },
  "sportivnye-34-39-2": { catSlug: "socks",       name: "Спортивные носки (34-39)" },
  "tula-designers":     { catSlug: "merch",        name: "Тульские Дизайнеры" },
};

// Реальные хардкод-дефолты для главной страницы (используются в injectMeta ниже).
// Экспортируются, чтобы админка SEO могла показать их как "текущее значение по умолчанию".
export const HOME_SEO_DEFAULT = {
  title: DEFAULT_TITLE,
  description: "Официальный интернет-магазин BOOOMERANGS. Одежда, носки и авторский мерч, коллекции артистов и лимитированные дропы. Доставка по всей России.",
};

export const CONCEPT_SEO_DEFAULT = {
  title: "Pre-drop — предзаказ будущих релизов",
  description: "Оформите предзаказ на будущие релизы BOOOMERANGS — доступ к лимитированным дропам раньше всех.",
};

export const MERCH_ORDER_SEO_DEFAULT = {
  title: "Производство мерча на заказ оптом — BOOOMERANGS",
  description: "Производство мерча на заказ от BOOOMERANGS: футболки и худи от 1 штуки, носки от 50 пар на артикул, аксессуары от 30 единиц. Бесплатная разработка дизайна, доставка по всей России.",
};

export const PARTNER_REGISTER_SEO_DEFAULT = {
  title: `Партнёрская программа ${SITE_NAME} — зарабатывай 15–25% на рекомендациях одежды`,
  description: "Рекомендуй одежду BOOOMERANGS и зарабатывай комиссию 15–25% с каждого заказа. Для самозанятых, ИП и юрлиц. Реферальная ссылка, личный кабинет, выплаты без минимума за 5 дней.",
};

export const ARTISTS: Record<string, { name: string; desc: string }> = {
  "goodtimes":      { name: "ГУДТАЙМС",          desc: "Официальный мерч ГУДТАЙМС — купить футболки, худи, аксессуары с символикой артиста. Доставка по всей России." },
  "molodostvnutri": { name: "Молодость внутри",   desc: "Официальный мерч Молодость внутри — купить одежду и аксессуары. Доставка по всей России." },
  "dikaya-myata":   { name: "ДИКАЯ МЯТА",         desc: "Официальный мерч ДИКАЯ МЯТА — купить худи, футболки, аксессуары. Доставка по всей России." },
  "dragni":         { name: "ДРАГНИ",             desc: "Официальный мерч ДРАГНИ — купить одежду и аксессуары с символикой артиста. Доставка по всей России." },
  "multfilmy":      { name: "МультFильмы",        desc: "Официальный мерч МультFильмы — купить уникальную одежду и аксессуары. Доставка по всей России." },
};

export const CATEGORIES: Record<string, { name: string; title?: string; desc: string }> = {
  "clothing": { name: "Одежда",      desc: "Купить одежду с авторскими принтами BOOOMERANGS — худи, свитшоты, футболки, шорты. Доставка по всей России." },
  "merch":    { name: "Мерч",        desc: "Купить официальный мерч артистов BOOOMERANGS — одежда и аксессуары с уникальными принтами. Доставка по всей России." },
  "socks":    {
    name: "Необычные носки с принтом",
    title: "Носки с принтами и рисунками — BOOOMERANGS",
    desc: "Купить необычные носки с принтом BOOOMERANGS: оригинальные носки с мемами, прикольные авторские рисунки, носки хорошего качества — хлопок 75%. Большой выбор принтов. Доставка по всей России СДЭК.",
  },
  "accessories": { name: "Аксессуары", desc: "Купить аксессуары BOOOMERANGS — шапки, сумки, ремни и другие аксессуары. Доставка по всей России." },
  "sale":     { name: "SALE",  desc: "Распродажа BOOOMERANGS — выгодные цены на одежду и аксессуары. Доставка по всей России." },
};

function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Strips HTML tags and collapses whitespace — used to feed admin-pasted HTML blocks
// (seoBody, specsHtml) into plain-text schema.org fields for bots that don't render HTML.
function stripHtml(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

// Разбирает specsHtml вида <li><b>Название:</b> значение</li> на пары
// «Имя → Значение» — отдельные PropertyValue, которые Яндекс/Google показывают
// строками в товарной карточке. Если разобрать нечего (произвольный HTML),
// возвращает пустой массив — вызывающий код падает на прежний вариант
// «Характеристики» одним значением.
function parseSpecPairs(html: string): Array<{ name: string; value: string }> {
  const pairs: Array<{ name: string; value: string }> = [];
  const liRe = /<li[^>]*>([\s\S]*?)<\/li>/gi;
  let m: RegExpExecArray | null;
  while ((m = liRe.exec(html)) !== null) {
    const li = m[1].trim();
    if (!li) continue;
    let name = "";
    let value = "";
    const bm = li.match(/<(?:b|strong)[^>]*>([\s\S]*?)<\/(?:b|strong)>[\s:]*([\s\S]*)/i);
    if (bm) {
      name = stripHtml(bm[1]);
      value = stripHtml(bm[2]);
    } else {
      const text = stripHtml(li);
      const ci = text.indexOf(":");
      if (ci <= 0) continue;
      name = text.slice(0, ci);
      value = text.slice(ci + 1);
    }
    name = name.replace(/^[-–—\s:]+/, "").replace(/[:：\s]+$/, "").replace(/\s+/g, " ").trim();
    value = value.replace(/^[:：,\s]+/, "").replace(/\s+/g, " ").trim();
    if (name && value) pairs.push({ name, value });
    if (pairs.length >= 30) break;
  }
  const seen = new Set<string>();
  return pairs.filter((p) => {
    const k = p.name.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function formatPrice(kopecks: number): string {
  return Math.round(kopecks / 100).toLocaleString("ru-RU") + " ₽";
}

function buildCategoryNoscript(catSlug: string, catName: string, catDesc: string, siteUrl: string): string {
  const products = getCachedProductsByCategory(catSlug, 80);
  if (products.length === 0) return "";

  const inStock = products.filter(p => p.stock > 0);
  const outOfStock = products.filter(p => p.stock === 0);
  const allSorted = [...inStock, ...outOfStock];

  const listItems = allSorted.map(p => {
    const status = p.stock > 0 ? "в наличии" : "под заказ";
    return `<li><a href="${escHtml(siteUrl + "/" + p.slug)}">${escHtml(p.name)}</a> — ${formatPrice(p.price)}, ${status}</li>`;
  }).join("\n");

  return `<noscript><div>` +
    `<h1>${escHtml(catName)}</h1>` +
    `<p>${escHtml(catDesc)}</p>` +
    `<p>Всего товаров: ${products.length}. В наличии: ${inStock.length}.</p>` +
    `<ul>\n${listItems}\n</ul>` +
    `</div></noscript>`;
}

function buildProductNoscript(meta: NonNullable<ReturnType<typeof getCachedProductMetaBySlug>>, siteUrl: string, slug: string): string {
  const price = formatPrice(meta.price);
  const status = meta.preorderEnabled ? "предзаказ" : meta.stock > 0 ? "в наличии" : "нет в наличии";
  const sizes = meta.sizes.length > 0 ? `Размеры: ${meta.sizes.join(", ")}.` : "";
  const colors = meta.colors.length > 0 ? `Цвета: ${meta.colors.join(", ")}.` : "";
  const desc = meta.description ? meta.description.slice(0, 300) : "";
  const catInfo = meta.category ? `Категория: ${meta.category}.` : "";
  const rating = getCachedRatingByProductId(meta.productId);
  const ratingStr = rating && rating.reviewCount >= 1
    ? `Рейтинг: ${rating.averageRating.toFixed(1)} из 5 (${rating.reviewCount} отзывов).`
    : "";

  const candidates = getCachedProductsForRecommendations();
  const recs = getRecommendationsSync(meta.productId, 4, candidates);
  const recsHtml = recs.length > 0
    ? `<h2>С этим часто берут</h2><ul>` +
      recs.map(r =>
        `<li><a href="${escHtml(siteUrl + "/" + r.slug)}">${escHtml(r.name)}</a> — ${formatPrice(r.price)}</li>`
      ).join("\n") +
      `</ul>`
    : "";

  const imagesHtml = meta.images.slice(0, 6).map((imgUrl, idx) => {
    const altLabel = idx === 0
      ? `${meta.title} — фото`
      : `${meta.title} — фото ${idx + 1}`;
    return `<img src="${escHtml(imgUrl)}" alt="${escHtml(altLabel)}" width="800" height="800" loading="lazy">`;
  }).join("\n");

  const aiSizeNote = meta.sizes.length > 0
    ? `<p>На странице доступен ИИ-подбор размера — нажмите «Подобрать размер с ИИ» для персональной рекомендации.</p>`
    : "";

  const seoBodyHtml = meta.seoBody ? `<h2>Подробнее о товаре</h2>${meta.seoBody}` : "";
  const specsHtmlBlock = meta.specsHtml
    ? `<h2>Характеристики</h2>${meta.specsHtml}`
    : (meta.composition || meta.careInstructions)
      ? `<h2>Состав и уход</h2>` +
        (meta.composition ? `<p>Состав: ${escHtml(meta.composition)}</p>` : "") +
        (meta.careInstructions ? `<p>Уход: ${escHtml(meta.careInstructions)}</p>` : "")
      : "";

  return `<noscript><div>` +
    `<h1>${escHtml(meta.title)} — купить</h1>` +
    `<p>Цена: ${escHtml(price)}. Статус: ${status}. ${escHtml(sizes)} ${escHtml(colors)} ${escHtml(catInfo)}</p>` +
    (desc ? `<p>${escHtml(desc)}</p>` : "") +
    (ratingStr ? `<p>${escHtml(ratingStr)}</p>` : "") +
    aiSizeNote +
    `<p>Доставка по всей России СДЭК.</p>` +
    (imagesHtml ? `<div>${imagesHtml}</div>` : "") +
    seoBodyHtml +
    specsHtmlBlock +
    `<p><a href="${escHtml(siteUrl + "/" + slug)}">Купить ${escHtml(meta.title)}</a></p>` +
    recsHtml +
    `</div></noscript>`;
}

function buildHomeNoscript(siteUrl: string): string {
  const products = getCachedAllVisibleProducts(24);
  const inStock = products.filter(p => p.stock > 0).slice(0, 12);

  const catLinks = Object.entries(CATEGORIES).map(([slug, cat]) =>
    `<li><a href="${escHtml(siteUrl + "/products/" + slug)}">${escHtml(cat.name)}</a></li>`
  ).join("\n");

  const productItems = inStock.map(p =>
    `<li><a href="${escHtml(siteUrl + "/" + p.slug)}">${escHtml(p.name)}</a> — ${formatPrice(p.price)}</li>`
  ).join("\n");

  return `<noscript><div>` +
    `<h1>BOOOMERANGS — официальный магазин российского бренда BOOOMERANGS</h1>` +
    `<p>Российский бренд одежды с авторскими принтами из Тулы. Авторские дизайны: худи, свитшоты, футболки, носки и аксессуары. Делаем вещи, которые носим сами. Доставка по всей России СДЭК.</p>` +
    `<h2>Категории</h2><ul>${catLinks}</ul>` +
    (productItems ? `<h2>Популярные товары</h2><ul>${productItems}</ul>` : "") +
    `<p><a href="${escHtml(siteUrl + "/products")}">Смотреть весь каталог</a></p>` +
    `</div></noscript>`;
}

function buildCatalogNoscript(siteUrl: string): string {
  const products = getCachedAllVisibleProducts(50);
  if (products.length === 0) return "";

  const catGroups: Record<string, typeof products> = {};
  for (const p of products) {
    if (!catGroups[p.category]) catGroups[p.category] = [];
    catGroups[p.category].push(p);
  }

  const catBlocks = Object.entries(CATEGORIES).map(([slug, cat]) => {
    const catProducts = catGroups[slug] || [];
    if (catProducts.length === 0) return "";
    const items = catProducts.slice(0, 10).map(p =>
      `<li><a href="${escHtml(siteUrl + "/" + p.slug)}">${escHtml(p.name)}</a> — ${formatPrice(p.price)}</li>`
    ).join("\n");
    return `<h2><a href="${escHtml(siteUrl + "/products/" + slug)}">${escHtml(cat.name)}</a></h2><ul>${items}</ul>`;
  }).filter(Boolean).join("\n");

  return `<noscript><div>` +
    `<h1>Каталог BOOOMERANGS — одежда и аксессуары</h1>` +
    `<p>Официальный магазин бренда BOOOMERANGS. Доставка по всей России.</p>` +
    catBlocks +
    `</div></noscript>`;
}

const DEFAULT_FAQ_ITEMS: Array<{ question: string; answer: string }> = [
  { question: "Как оформить заказ?", answer: "Выберите понравившиеся товары, добавьте их в корзину, перейдите к оформлению и заполните данные для доставки. После оформления заказа вам придёт уведомление на электронную почту. Отследить статус заказа и местонахождение посылки можно в личном кабинете." },
  { question: "Какие способы оплаты доступны?", answer: "Мы принимаем оплату банковскими картами через ЮKassa и Т-Банк. Доступны банковские карты (Visa, MasterCard, МИР), СБП (Система быстрых платежей), а также Т-Pay." },
  { question: "Сколько стоит доставка?", answer: "Доставка по России осуществляется через СДЭК. Стоимость рассчитывается автоматически при оформлении заказа в зависимости от региона и веса посылки." },
  { question: "Сколько времени занимает доставка?", answer: "Срок доставки зависит от вашего региона и выбранного способа доставки — обычно от 1 до 10 рабочих дней по России." },
  { question: "Можно ли вернуть или обменять товар?", answer: "Да, вы можете вернуть или обменять товар в течение 14 дней с момента получения. Товар должен сохранить товарный вид, бирки и упаковку. Подробнее в разделе 'Доставка и возврат' на странице товара." },
  { question: "Как подобрать размер?", answer: "На странице каждого товара есть таблица размеров с точными замерами. Если у вас остались вопросы, напишите нам в Telegram или на почту — поможем с выбором." },
  { question: "Есть ли у вас офлайн-магазин?", answer: "Мы работаем онлайн, но наша одежда уже представлена у дистрибьюторов более чем в 40 городах России. Также планируем открытие собственного шоурума — следите за новостями в наших соцсетях!" },
  { question: "Как связаться с поддержкой?", answer: "Напишите нам на info@booomerangs.ru, в Telegram @bmg_booomerangs или в группу ВКонтакте vk.com/bmgbrand. Мы отвечаем в течение 24 часов." },
];

const DEFAULT_ABOUT = {
  title: "Мы —",
  titleAccent: "Booomerangs",
  description: "Базируясь в Туле — городе мастеров, пряников и самоваров — мы создаем вещи для повседневной жизни. На нашем счету более 200 моделей носков (мемных и просто ярких), а также собственная линейка качественной одежды, в которую входят куртки, худи, джоггеры, футболки, шорты и аксессуары.",
  quote: "Делаем вещи, которые носим сами",
};

const DEFAULT_VACANCIES = {
  pageTitle: "Вакансии",
  pageSubtitle: "Присоединяйся к команде BOOOMERANGS! Мы всегда в поиске талантливых и увлечённых людей.",
  hrEmail: "hr@booomerangs.ru",
  vacancies: [
    { title: "Менеджер по продажам", location: "Тула", type: "Полная занятость", description: "Ищем активного менеджера для работы с клиентами и развития продаж в онлайн и офлайн каналах." },
    { title: "SMM-специалист", location: "Удалённо", type: "Частичная занятость", description: "Ведение социальных сетей бренда, создание контента, взаимодействие с аудиторией." },
    { title: "Дизайнер одежды", location: "Тула", type: "Полная занятость", description: "Разработка новых коллекций, работа с принтами и паттернами, подбор материалов." },
  ],
};

const DEFAULT_BLOG_POSTS: Array<{ title: string; date: string; category: string; author: string; excerpt: string }> = [
  { title: "SS'26: Новая эстетика уличной моды", date: "15 января 2026", category: "Коллекции", author: "BMG Team", excerpt: "Исследуем грани между российской уличной модой и современным искусством в новом дропе." },
  { title: "Лукбук: Urban Vibes в ритме города", date: "10 января 2026", category: "Лукбук", author: "BMG Team", excerpt: "Как сочетать комфорт и стиль в динамичной городской среде. Наш взгляд на повседневность." },
  { title: "Коллаб: BMG x Tula Artists", date: "5 января 2026", category: "Коллаборации", author: "BMG Team", excerpt: "Лимитированная серия, созданная совместно с локальными художниками Тулы." },
];

// Читает реальный контент FAQ, отредактированный в админке (static_pages.faq_data),
// с фолбэком на DEFAULT_FAQ_ITEMS — та же логика парсинга, что в client/src/pages/FAQ.tsx,
// чтобы structured data и noscript-разметка всегда совпадали с тем, что видит пользователь.
function getFaqItems(): FaqItem[] {
  try {
    const items = normalizeFaqItems(getCachedRawPageSettings("static_pages")?.faq_data);
    if (items.length > 0) return items;
  } catch (e) {
    logError("[Static] FAQ items parse error:", e);
  }
  return DEFAULT_FAQ_ITEMS;
}

function buildFaqNoscript(): string {
  const items = groupFaqItems(getFaqItems()).map(group => {
    const questionTag = group.title ? "h3" : "h2";
    const heading = group.title ? `<h2>${escHtml(group.title)}</h2>` : "";
    const questions = group.items.map(item =>
      `<${questionTag}>${escHtml(item.question)}</${questionTag}><p>${escHtml(item.answer)}</p>`
    ).join("\n");
    return heading + questions;
  }).join("\n");
  return `<noscript><div>` +
    `<h1>Часто задаваемые вопросы</h1>` +
    `<p>Ответы на популярные вопросы о заказах, доставке и возврате BOOOMERANGS.</p>` +
    items +
    `</div></noscript>`;
}

function buildPartnerNoscript(): string {
  return `<noscript><div>` +
    `<h1>Партнёрская программа BOOOMERANGS</h1>` +
    `<p>Реферальная программа с комиссией 15–25% с каждого заказа и авторский мерч для артистов, блогеров и брендов. Для самозанятых, ИП и юридических лиц.</p>` +
    `<h2>Реферальная программа</h2>` +
    `<ul>` +
    `<li>Комиссия 15–25% с каждого оплаченного заказа</li>` +
    `<li>Атрибуция 30 дней</li>` +
    `<li>Выплаты без минимальной суммы за 5 рабочих дней</li>` +
    `</ul>` +
    `<h2>Мерч для артистов и брендов</h2>` +
    `<ul>` +
    `<li>Персональная страница booomerangs.ru/@ваш-slug</li>` +
    `<li>Витрина мерча и авторские коллекции</li>` +
    `<li>Договорной процент комиссии</li>` +
    `</ul>` +
    `<p><a href="/partner/register">Стать партнёром</a> · <a href="/merch-na-zakaz">Мерч на заказ</a></p>` +
    `</div></noscript>`;
}

function buildWholesaleNoscript(): string {
  return `<noscript><div>` +
    `<h1>Оптовые продажи BOOOMERANGS</h1>` +
    `<p>Оптовые поставки носков и одежды BOOOMERANGS с собственного производства в Туле. Для ИП и юридических лиц.</p>` +
    `<h2>Условия</h2>` +
    `<ul>` +
    `<li>Носки — от 5 000 ₽ (от 2 штук на артикул)</li>` +
    `<li>Одежда — от 10 000 ₽</li>` +
    `<li>Маркировка «Честный знак»</li>` +
    `<li>Доставка: СДЭК, ПЭК, Деловые линии, Байкал, Почта России</li>` +
    `</ul>` +
    `<p><a href="/wholesale/register">Стать оптовым партнёром</a></p>` +
    `</div></noscript>`;
}

function buildAboutNoscript(): string {
  return `<noscript><div itemscope itemtype="https://schema.org/Organization">` +
    `<h1>О бренде BOOOMERANGS</h1>` +
    `<p itemprop="description">BOOOMERANGS — российский бренд одежды и аксессуаров с авторскими принтами из Тулы. Основан в 2006 году. Собственное производство с 2019 года в Узловском районе Тульской области. Производим худи, свитшоты, футболки, носки и аксессуары. Делаем вещи, которые носим сами.</p>` +
    `<h2>Цифры</h2>` +
    `<ul>` +
    `<li>2006 — год открытия первого магазина StreetWear</li>` +
    `<li>200+ моделей носков в каталоге</li>` +
    `<li>100+ магазинов по всей России</li>` +
    `</ul>` +
    `<h2>История</h2>` +
    `<ul>` +
    `<li><strong>2006</strong> — открыли StreetWear — мультибренд уличной одежды. С него всё началось.</li>` +
    `<li><strong>2019</strong> — запустили полный производственный цикл в Узловском районе Тульской области. Теперь шьём, печатаем и упаковываем сами.</li>` +
    `<li><strong>2020</strong> — в пандемию сделали первые мемные носки с принтами соды, соли и сахара. Покупатели оценили.</li>` +
    `</ul>` +
    `<h2>Что мы делаем</h2>` +
    `<ul>` +
    `<li><strong>Одежда</strong> — футболки, худи, свитшоты, куртки, брюки — оверсайз-силуэт, унисекс.</li>` +
    `<li><strong>Носки</strong> — 200+ моделей: мемные, яркие, классические. Одни из самых узнаваемых в России.</li>` +
    `<li><strong>Аксессуары</strong> — шопперы, кепки, шапки, сумки.</li>` +
    `<li><strong>Мерч под ключ</strong> — производим официальный мерч для артистов, фестивалей и брендов. Официальный партнёр мерча «Дикая мята».</li>` +
    `</ul>` +
    `<h2>Слово основателя</h2>` +
    `<blockquote>«Сначала приходит вдохновение. Потом эскиз, подбор тканей, тестирование — стираем и носим сами, пока не убедимся что вещь готова. И только потом — в производство.»</blockquote>` +
    `<p>Евгений Соболев — основатель BOOOMERANGS</p>` +
    `<h2>Признание</h2>` +
    `<p>Участник VI федерального форума-фестиваля Российская Креативная Неделя. Включены в экосистему креативных индустрий Тульской области.</p>` +
    `<p><a href="/products">Перейти в каталог</a> · <a href="/merch-na-zakaz">Заказать мерч</a></p>` +
    `</div></noscript>`;
}

function buildVacanciesNoscript(): string {
  const items = DEFAULT_VACANCIES.vacancies.map(v =>
    `<li><strong>${escHtml(v.title)}</strong> — ${escHtml(v.location)}, ${escHtml(v.type)}. ${escHtml(v.description)}</li>`
  ).join("\n");
  return `<noscript><div>` +
    `<h1>${escHtml(DEFAULT_VACANCIES.pageTitle)}</h1>` +
    `<p>${escHtml(DEFAULT_VACANCIES.pageSubtitle)}</p>` +
    `<ul>${items}</ul>` +
    `<p>Резюме отправляйте на <a href="mailto:${escHtml(DEFAULT_VACANCIES.hrEmail)}">${escHtml(DEFAULT_VACANCIES.hrEmail)}</a></p>` +
    `</div></noscript>`;
}

function buildBlogListNoscript(siteUrl: string): string {
  // Реальные статьи из blog_pages (та же логика, что в bot-ssr renderBlog):
  // ссылки ведут только на существующие статьи, заголовки/даты — настоящие.
  // Раньше здесь были DEFAULT_BLOG_POSTS с фейковыми анонсами.
  const homeSettings = getCachedRawPageSettings("home") as Record<string, any> | null;
  const blogPages = getCachedRawPageSettings("blog_pages") as Record<string, any> | null;
  const rawItems: any[] = homeSettings?.blog?.items || DEFAULT_BLOG_POSTS;
  const posts = rawItems
    .map((item: any, idx: number) => {
      const resolved = resolveBlogPostForSsr(blogPages, rawItems, idx);
      return {
        url: resolved ? `${siteUrl}/blog/${idx}` : "",
        title: resolved?.title || item?.title || "",
        date: resolved?.date || item?.date || "",
        category: resolved?.category || item?.category || "",
        excerpt: resolved?.excerpt || item?.excerpt || "",
      };
    })
    .filter((p: any) => p.title);
  const items = posts.map((p: any) =>
    `<li>${p.url ? `<a href="${escHtml(p.url)}">${escHtml(p.title)}</a>` : escHtml(p.title)} — ${escHtml(p.date)}, ${escHtml(p.category)}. ${escHtml(p.excerpt)}</li>`
  ).join("\n");
  return `<noscript><div>` +
    `<h1>Блог BOOOMERANGS</h1>` +
    `<p>Новости бренда, тренды российской моды, новые коллекции и коллаборации с артистами.</p>` +
    `<ul>${items}</ul>` +
    `</div></noscript>`;
}

/**
 * Noscript-блок статьи /blog/{id}: один H1, мета-строка, главная картинка
 * и полный HTML-текст. Нужен, чтобы контент статьи был в первом HTML-ответе
 * даже тогда, когда отдаётся клиентская оболочка (не бот-рендер).
 */
function buildBlogPostNoscript(post: BlogPostForSsr, siteUrl: string): string {
  const image = post.image
    ? (post.image.startsWith("http") ? post.image : `${siteUrl}${post.image}`)
    : "";
  const metaLine = [
    post.date ? `<time datetime="${escHtml(post.dateIso)}">${escHtml(post.date)}</time>` : "",
    escHtml(post.category),
    escHtml(post.author),
  ].filter(Boolean).join(" · ");
  return `<noscript><article>` +
    `<h1>${escHtml(post.title)}</h1>` +
    (metaLine ? `<p>${metaLine}</p>` : "") +
    (image ? `<img src="${escHtml(image)}" alt="${escHtml(post.title)}" style="max-width:100%;height:auto">` : "") +
    sanitizeHtmlBlock(post.content) +
    `<p><a href="${escHtml(siteUrl + "/blog")}">← Все статьи блога</a></p>` +
    `</article></noscript>`;
}

function injectSeoBody(html: string, noscriptBlock: string): string {
  if (!noscriptBlock) return html;
  return html.replace("</body>", `${noscriptBlock}\n</body>`);
}

// Единая сущность Organization с @id — используется как ссылка (brand/seller)
// на карточках товаров, чтобы Google/Яндекс распознавали продавца как ту же
// полноценную организацию, что описана на главной странице, а не как
// анонимную заглушку без url/logo/sameAs.
function buildOrganizationSchema(siteUrl: string) {
  return {
    "@type": "Organization",
    "@id": `${siteUrl}/#organization`,
    "name": SITE_NAME,
    "alternateName": "Booomerangs",
    "url": siteUrl,
    "logo": `${siteUrl}/favicon.png`,
    "sameAs": [
      "https://vk.com/bmgbrand",
      "https://t.me/bmg_booomerangs",
    ],
    "address": {
      "@type": "PostalAddress",
      "addressLocality": "Тула",
      "addressCountry": "RU",
    },
  };
}

// Реальная политика возврата — 14 дней, совпадает с текстом FAQ/Terms/страницы товара.
function buildMerchantReturnPolicy(siteUrl: string) {
  return {
    "@type": "MerchantReturnPolicy",
    "applicableCountry": "RU",
    "returnPolicyCategory": "https://schema.org/MerchantReturnFiniteReturnWindow",
    "merchantReturnDays": 14,
    "returnMethod": "https://schema.org/ReturnByMail",
    "returnFees": "https://schema.org/ReturnFeesCustomerResponsibility",
  };
}

// Стандартные условия доставки по России СДЭК/Яндекс.
function buildShippingDetails() {
  return {
    "@type": "OfferShippingDetails",
    "shippingRate": {
      "@type": "MonetaryAmount",
      "currency": "RUB",
      "minValue": "0",
      "maxValue": "600",
    },
    "shippingDestination": {
      "@type": "DefinedRegion",
      "addressCountry": "RU",
    },
    "deliveryTime": {
      "@type": "ShippingDeliveryTime",
      "handlingTime": {
        "@type": "QuantitativeValue",
        "minValue": 1,
        "maxValue": 2,
        "unitCode": "DAY",
      },
      "transitTime": {
        "@type": "QuantitativeValue",
        "minValue": 1,
        "maxValue": 10,
        "unitCode": "DAY",
      },
    },
  };
}

function buildProductJsonLd(meta: NonNullable<ReturnType<typeof getCachedProductMetaBySlug>>, slug: string, siteUrl: string): string {
  const productUrl = siteUrl + "/" + slug;

  const rating = getCachedRatingByProductId(meta.productId);
  const organizationSchema = buildOrganizationSchema(siteUrl);

  // Полный путь товара в breadcrumb (категория → подкатегория → под-подкатегория).
  // Резолвер тот же, что в sitemap/SSR; имена/слаги берём из shared/schema.ts.
  const bcPaths = sortProductCategoryPaths(resolveProductCategoryPaths(
    { category: meta.category, subcategory: meta.subcategory, subSubcategory: meta.subSubcategory, additionalCategories: meta.additionalCategories },
    buildCategoryIndex(SCHEMA_CATEGORIES),
  ));
  const bcPrimary = bcPaths[0] || null;
  const bcItems: any[] = [
    { "@type": "ListItem", "position": 1, "name": "Главная", "item": siteUrl },
    { "@type": "ListItem", "position": 2, "name": "Каталог", "item": `${siteUrl}/products` },
  ];
  let bcPos = 3;
  if (bcPrimary) {
    bcItems.push({ "@type": "ListItem", "position": bcPos++, "name": SCHEMA_CATEGORIES[bcPrimary.categorySlug]?.name || bcPrimary.categorySlug, "item": `${siteUrl}/products/${bcPrimary.categorySlug}` });
    if (bcPrimary.subcategorySlug) {
      bcItems.push({ "@type": "ListItem", "position": bcPos++, "name": bcPrimary.subcategoryName || bcPrimary.subcategorySlug, "item": `${siteUrl}/${bcPrimary.subcategorySlug}` });
    }
    if (bcPrimary.subcategorySlug && bcPrimary.subSubcategorySlug) {
      bcItems.push({ "@type": "ListItem", "position": bcPos++, "name": bcPrimary.subSubcategoryName || bcPrimary.subSubcategorySlug, "item": `${siteUrl}/products/${bcPrimary.categorySlug}/${bcPrimary.subcategorySlug}/${bcPrimary.subSubcategorySlug}` });
    }
  } else if (meta.category) {
    bcItems.push({ "@type": "ListItem", "position": bcPos++, "name": CATEGORIES[meta.category]?.name || meta.category, "item": `${siteUrl}/products/${meta.category}` });
  }
  bcItems.push({ "@type": "ListItem", "position": bcPos, "name": meta.title, "item": productUrl });

  const breadcrumbSchema = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    "itemListElement": bcItems,
  };

  // Единый генератор JSON-LD (shared/product-jsonld.ts): на странице ровно один
  // Product — уникальный sku + inProductGroupWithID, розничная цена со скидкой,
  // наличие из карточки, url только внутри offers. Ручное поле «SEO микроразметка
  // JSON-LD» из админки отключено 2026-09-23 (старые записи — архив в БД).
  const productSchema = buildAutoProductJsonLd({
    id: meta.productId,
    name: meta.title,
    seoName: meta.seoTitle,
    description: meta.description,
    seoDescription: meta.seoDescription,
    images: meta.images.length > 0 ? meta.images : [meta.image],
    siteUrl,
    url: productUrl,
    sku: meta.article,
    modelSku: meta.modelSku,
    color: meta.color || meta.colors[0] || null,
    category: bcPrimary
      ? [
          SCHEMA_CATEGORIES[bcPrimary.categorySlug]?.name || bcPrimary.categorySlug,
          bcPrimary.subcategoryName,
          bcPrimary.subSubcategoryName,
        ]
      : [SCHEMA_CATEGORIES[meta.category]?.name || meta.category],
    sizes: meta.sizes,
    specsHtml: meta.specsHtml,
    composition: meta.composition,
    careInstructions: meta.careInstructions,
    measurements: meta.measurements,
    seoBody: meta.seoBody,
    price: meta.price,
    salePrice: meta.salePrice,
    discountPercent: meta.discountPercent,
    stock: meta.stock,
    stockBySize: meta.sizeStock,
    preorder: meta.preorderEnabled,
    aggregateRating: rating && rating.reviewCount >= 1
      ? { ratingValue: rating.averageRating.toFixed(1), reviewCount: rating.reviewCount }
      : null,
  }, { onError: (message) => logError("[static] " + message) });

  return JSON.stringify([productSchema, organizationSchema, breadcrumbSchema].filter(Boolean));
}

export function injectMeta(html: string, opts: {
  title: string;
  description: string;
  ogImage: string;
  ogType?: string;
  canonical?: string;
  jsonLd?: string;
}): string {
  const { title, description, ogImage, ogType = "website", canonical, jsonLd } = opts;
  const t = escHtml(title);
  function trimDescStatic(s: string, max = 155): string {
    if (s.length <= max) return s;
    const cut = s.lastIndexOf(" ", max);
    return (cut > 60 ? s.slice(0, cut) : s.slice(0, max)) + "…";
  }
  const d = escHtml(trimDescStatic(description));
  const img = escHtml(ogImage);

  html = html.replace(/<title>[^<]*<\/title>/, `<title>${t}</title>`);
  html = html.replace(/<meta name="description" content="[^"]*"/, `<meta name="description" content="${d}"`);
  html = html.replace(/<meta property="og:title" content="[^"]*"/, `<meta property="og:title" content="${t}"`);
  html = html.replace(/<meta property="og:description" content="[^"]*"/, `<meta property="og:description" content="${d}"`);
  html = html.replace(/<meta property="og:image" content="[^"]*"/, `<meta property="og:image" content="${img}"`);
  html = html.replace(/<meta property="og:type" content="[^"]*"/, `<meta property="og:type" content="${ogType}"`);
  html = html.replace(/<meta name="twitter:title" content="[^"]*"/, `<meta name="twitter:title" content="${t}"`);
  html = html.replace(/<meta name="twitter:description" content="[^"]*"/, `<meta name="twitter:description" content="${d}"`);
  html = html.replace(/<meta name="twitter:image" content="[^"]*"/, `<meta name="twitter:image" content="${img}"`);

  if (canonical) {
    // data-rh — маркер тегов, которыми управляет react-helmet-async: при
    // гидратации Helmet удаляет такие теги и ставит свои. Без него в <head>
    // оставались два description/canonical/og-набора (серверный + клиентский).
    const canonTag = `<link rel="canonical" href="${escHtml(canonical)}" data-rh="true">`;
    if (html.includes('<link rel="canonical"')) {
      html = html.replace(/<link rel="canonical"[^>]*>/, canonTag);
    } else {
      html = html.replace('</head>', `    ${canonTag}\n  </head>`);
    }
    const ogUrlTag = `<meta property="og:url" content="${escHtml(canonical)}" data-rh="true">`;
    if (html.includes('<meta property="og:url"')) {
      html = html.replace(/<meta property="og:url"[^>]*>/, ogUrlTag);
    } else {
      html = html.replace('</head>', `    ${ogUrlTag}\n  </head>`);
    }
  }

  if (jsonLd) {
    const ldTag = `<script type="application/ld+json" data-rh="true">${jsonLd}</script>`;
    html = html.replace('</head>', `    ${ldTag}\n  </head>`);
  }

  return html;
}

export function serveStatic(app: Express) {
  const distPath = path.resolve(__dirname, "public");
  if (!fs.existsSync(distPath)) {
    throw new Error(
      `Could not find the build directory: ${distPath}, make sure to build the client first`,
    );
  }

  const assetsDir = path.join(distPath, "assets");
  const indexHtmlPath = path.resolve(distPath, "index.html");
  let cssFileName = "";
  let jsFileName = "";
  let allJsChunks: string[] = [];
  let homeChunkFileName = "";
  try {
    const files = fs.readdirSync(assetsDir);
    cssFileName = files.find((f: string) => f.endsWith(".css") && f.startsWith("index-")) || "";
    // The entry chunk is whatever index.html actually loads, NOT the first
    // "index-*.js" alphabetically — there can be a second, smaller chunk whose
    // hash sorts before the entry (e.g. index-BvF... < index-DaK...). Getting
    // this wrong would re-preload the 150 KB entry as a "shared" chunk.
    let entryFileName = "";
    try {
      const idxHtml = fs.readFileSync(indexHtmlPath, "utf-8");
      const entryMatch = idxHtml.match(/<script[^>]*src="\/assets\/(index-[^"]+\.js)"/);
      entryFileName = entryMatch ? entryMatch[1] : "";
    } catch {}
    jsFileName = entryFileName || files.find((f: string) => f.endsWith(".js") && f.startsWith("index-")) || "";
    // Home page chunk is lazy-loaded by React Router — preloaded per-request on "/".
    homeChunkFileName = files.find((f: string) => f.endsWith(".js") && f.startsWith("Home-")) || "";
    // Page-specific chunks — load lazily per route, never preload globally
    const pageChunkPrefixes = [
      "Admin", "Home", "ProductList", "ProductDetail", "Cart", "Checkout",
      "Profile", "About", "FAQ", "Blog", "BlogDetail", "ArtistPage",
      "WholesaleRegister", "WholesaleProfile", "WholesalePreorder",
      // Partner pages are heavy (PartnerProfile ≈136 KB) and only used after
      // partner login — never preload them on the storefront/home page.
      "Partner",
      "GiftCard", "Order", "Favorites", "Links", "TrackOrder",
      // "Concept" covers both ConceptPage and ConceptCampaignPage.
      "Concept", "PreorderCheckout", "Vacancies", "Terms", "Privacy", "SlugResolver",
      "VerifyEmail", "ResetPassword", "MerchOrder", "Care",
      // Deferred widgets loaded via requestIdleCallback — never preload globally.
      "ChatWidget", "CookieConsent", "NewsletterPopup"
    ];
    const isPageChunk = (name: string) =>
      pageChunkPrefixes.some(prefix => name.startsWith(prefix));

    // Admin-only heavy chunks — never preload for regular users
    const neverPreloadPrefixes = ['vendor-editor', 'vendor-charts', 'vendor-pdf'];
    // Lazy-only modules (loaded on demand via React.lazy / user interaction):
    // preloading them in <head> forces the browser to download AND parse them
    // on every page even though the first screen doesn't need them.
    const lazyChunkPrefixes = [
      'vendor-motion', // загружается только при первом включении музыки / drawer
      'GlobalPlayer', 'MusicDrawer',
      'Footer', // рендерится ниже первого экрана, React сам докачает
      'AuthModal', 'SearchModal', 'ChatWidget',
      'ProgramInfoDialog', 'WholesaleLanding', 'AddonOrderDialog',
      'PreorderSubscribeWidget', 'DolyameWidget', 'YooKassaWidget',
      'TransportCompanyCards', 'PromoBanner', 'FeaturedDrop', 'BrandLoader',
      'CookieConsent', 'NewsletterPopup', 'FullScreenPlayer',
    ];
    const isNeverPreload = (name: string) =>
      neverPreloadPrefixes.some(prefix => name.startsWith(prefix)) ||
      lazyChunkPrefixes.some(prefix => name.startsWith(prefix));

    allJsChunks = files
      .filter((f: string) => f.endsWith(".js") && f !== jsFileName && !isPageChunk(f) && !isNeverPreload(f))
      .sort((a: string, b: string) => {
        try {
          const sizeA = fs.statSync(path.join(assetsDir, a)).size;
          const sizeB = fs.statSync(path.join(assetsDir, b)).size;
          return sizeB - sizeA;
        } catch { return 0; }
      })
      .slice(0, 15);
  } catch {}

  const criticalChunks = allJsChunks.slice(0, 8);
  // ВАЖНО: secondaryChunks больше не прелоадятся — modulepreload в <head>
  // заставляет браузер качать и парсить чанки ещё до первого рендера.
  // React сам подтянет их через import(), когда они реально понадобятся.
  const secondaryChunks: string[] = [];

  let cachedHtml = "";
  try {
    let html = fs.readFileSync(indexHtmlPath, "utf-8");

    // LCP: logo is always the first meaningful image — preload it on every page
    const logoPreloadTag = `    <link rel="preload" as="image" href="/images/boomerangs-logo.webp" fetchpriority="high">`;
    html = html.replace('</head>', `${logoPreloadTag}\n  </head>`);

    const modulePreloadTags = criticalChunks
      .map(chunk => `    <link rel="modulepreload" href="/assets/${chunk}">`)
      .join('\n');
    if (modulePreloadTags) {
      html = html.replace('</head>', `${modulePreloadTags}\n  </head>`);
    }

    if (cssFileName) {
      const escapedCss = cssFileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const cssRegex = new RegExp(`<link[^>]*href="/assets/${escapedCss}"[^>]*>`, 'g');
      const asyncCss = `<link rel="preload" as="style" href="/assets/${cssFileName}"><link rel="stylesheet" href="/assets/${cssFileName}" media="print" onload="this.media='all'"><noscript><link rel="stylesheet" href="/assets/${cssFileName}"></noscript>`;
      const replaced = html.replace(cssRegex, asyncCss);
      if (replaced !== html) {
        html = replaced;
        console.log(`[Static] CSS async loading applied for ${cssFileName}`);
      } else {
        logWarn(`[Static] CSS tag not found in HTML for ${cssFileName}, blocking CSS remains`);
      }
    } else {
      logWarn("[Static] No CSS file found in assets directory");
    }

    cachedHtml = html;
  } catch {
    cachedHtml = "";
  }

  app.use(express.static(distPath, {
    maxAge: '1y',
    immutable: true,
    index: false, // Prevent express.static from serving index.html directly for "/" — injection must happen in the catch-all handler
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.html') || filePath.endsWith('sw.js')) {
        // sw.js must never be cached — browsers must be able to pick up new
        // versions (and new cache strategies) immediately on the next visit.
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      }
      if (filePath.endsWith('.css') || filePath.endsWith('.js')) {
        res.setHeader('X-Content-Type-Options', 'nosniff');
      }
    }
  }));

  // Rarely-changing marketing/content pages: safe to cache briefly with revalidation in background.
  // Excludes anything with live price/stock/availability data (home, product, category, catalog, cart, checkout, profile, etc).
  const CACHEABLE_STATIC_PATHS = new Set(['/about', '/faq', '/vacancies', '/blog', '/terms', '/privacy', '/links', '/care', '/concept']);
  // Individual blog posts (/blog/123) also rarely change once published.
  const CACHEABLE_STATIC_PREFIXES = ['/blog/'];

  app.use("*", async (req, res) => {
    const url = req.originalUrl;
    const cleanUrl = url.split('?')[0].split('#')[0];
    const siteUrl = process.env.SITE_URL || `${req.protocol}://${req.get('host')}`;

    // Легаси-адреса старого сайта и технические варианты slug'ов: один 301
    // на живую страницу либо 410. Тот же резолвер, что в bot-ssr.
    const legacyDecision = resolveLegacyUrl(
      cleanUrl,
      (slug) => !!getCachedProductMetaBySlug(slug),
      getCachedProductSlugAlias,
    );
    if (legacyDecision) {
      if (legacyDecision.status === 301) {
        return res.redirect(301, legacyDecision.target);
      }
      res.status(410);
      res.setHeader('Cache-Control', 'no-store');
      return res.type('text/html').send(
        '<!doctype html><html lang="ru"><head><meta charset="UTF-8">' +
          '<meta name="robots" content="noindex"><title>410 — Страница удалена | BOOOMERANGS</title></head>' +
          '<body><h1>410 — Страница удалена</h1>' +
          '<p>Этой страницы больше нет. Возможно, товар снят с продажи или ссылка устарела.</p>' +
          '<p><a href="/">На главную</a> · <a href="/products">Каталог</a></p></body></html>',
      );
    }

    // Легаси `/products?category=<slug>` → канонический `/products/<slug>` (301).
    // Только когда `category` — единственный параметр: фильтры не трогаем (ТЗ п.2).
    const legacyCatRedirect = legacyCategoryParamRedirect(url);
    if (legacyCatRedirect) {
      return res.redirect(301, legacyCatRedirect);
    }

    // Дедупликация URL блога: /blog/{id}/ → /blog/{id}, /blog/ → /blog (301).
    if (cleanUrl === "/blog/") {
      return res.redirect(301, "/blog");
    }
    if (cleanUrl.startsWith("/blog/") && cleanUrl.endsWith("/")) {
      return res.redirect(301, cleanUrl.replace(/\/+$/, ""));
    }

    if (CACHEABLE_STATIC_PATHS.has(cleanUrl) || CACHEABLE_STATIC_PREFIXES.some(p => cleanUrl.startsWith(p))) {
      // Public, short max-age with background revalidation — reduces TTFB for bots/crawlers
      // repeatedly hitting rarely-updated pages, while still picking up CMS edits within minutes.
      res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600');
    } else {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    }

    let routeLcpImage = "";

    const isKnownRoute = KNOWN_STATIC_ROUTES.has(cleanUrl) || KNOWN_STATIC_PREFIXES.some(p => url.startsWith(p));
    const slugMatch = !isKnownRoute ? cleanUrl.match(/^\/([a-z0-9][a-z0-9-]*[a-z0-9])(?:\/?)$/) : null;
    // let: несуществующая статья блога переводит роут в 404 ниже.
    let isValidRoute = isKnownRoute || !!slugMatch;
    let detectedProductSlug = '';
    if (slugMatch) {
      try {
        detectedProductSlug = decodeURIComponent(slugMatch[1]);
        routeLcpImage = getCachedProductImageBySlug(detectedProductSlug);
      } catch {}
    }

    // 301: устаревшие плоские URL, у которых изменилась реальная страница
    // (шапки → под-подкатегория, старые «спортивные» носки → категория носков).
    // Иначе человек получал 200-оболочку с self-canonical, а робот — 404.
    if (detectedProductSlug && !routeLcpImage && STATIC_LEGACY_FLAT_REDIRECTS[detectedProductSlug]) {
      return res.redirect(301, STATIC_LEGACY_FLAT_REDIRECTS[detectedProductSlug]);
    }
    // 301: transliterated Cyrillic subcategory slugs → English canonical
    if (detectedProductSlug && STATIC_CYRILLIC_TO_CANONICAL[detectedProductSlug]) {
      return res.redirect(301, `/${STATIC_CYRILLIC_TO_CANONICAL[detectedProductSlug]}`);
    }
    // 301: legacy category slugs (e.g. /rasprodazha → /products/sale)
    if (detectedProductSlug && STATIC_LEGACY_CATEGORY_MAP[detectedProductSlug]) {
      return res.redirect(301, `/products/${STATIC_LEGACY_CATEGORY_MAP[detectedProductSlug]}`);
    }

    if (!routeLcpImage) {
      const lcpImages = getCachedLcpImageUrls();
      if (lcpImages.length > 0) routeLcpImage = lcpImages[0];
    }

    const linkParts: string[] = [];
    if (jsFileName) linkParts.push(`</assets/${jsFileName}>; rel=modulepreload`);
    for (const chunk of criticalChunks) linkParts.push(`</assets/${chunk}>; rel=modulepreload`);
    for (const chunk of secondaryChunks) linkParts.push(`</assets/${chunk}>; rel=modulepreload; nopush`);
    if (routeLcpImage) linkParts.push(`<${routeLcpImage}>; rel=preload; as=image; fetchpriority=high`);

    const isHomePage = url === "/" || url === "";
    if (isHomePage) {
      // Preload the lazy Home route chunk in parallel with the entry chunk,
      // instead of waiting for React Router to trigger a second round-trip.
      if (homeChunkFileName) linkParts.push(`</assets/${homeChunkFileName}>; rel=modulepreload`);
      linkParts.push(`</api/products?page=1&limit=24>; rel=preload; as=fetch`);
      linkParts.push(`</api/page-settings/home>; rel=preload; as=fetch`);
      linkParts.push(`</api/page-settings/navbar>; rel=preload; as=fetch`);
    }
    if (linkParts.length > 0) res.setHeader('Link', linkParts.join(', '));

    if (!cachedHtml) {
      return res.sendFile(path.resolve(distPath, "index.html"));
    }

    let html = cachedHtml;

    html = html.replace(
      /<meta property="og:image" content="\/favicon\.png"/,
      `<meta property="og:image" content="${siteUrl}/favicon.png"`
    );
    html = html.replace(
      /<meta name="twitter:image" content="\/favicon\.png"/,
      `<meta name="twitter:image" content="${siteUrl}/favicon.png"`
    );
    // Safety net: абсолютизировать og-image.png если по какой-то причине остался относительным
    html = html.replace(
      /<meta property="og:image" content="\/og-image\.png"/,
      `<meta property="og:image" content="${siteUrl}/og-image.png"`
    );
    html = html.replace(
      /<meta name="twitter:image" content="\/og-image\.png"/,
      `<meta name="twitter:image" content="${siteUrl}/og-image.png"`
    );

    if (routeLcpImage) {
      const preloadTag = `<link rel="preload" as="image" href="${routeLcpImage}" fetchpriority="high">`;
      html = html.replace('</head>', `    ${preloadTag}\n  </head>`);
    }

    if (isHomePage) {
      if (homeChunkFileName) {
        const homeChunkTag = `<link rel="modulepreload" href="/assets/${homeChunkFileName}">`;
        html = html.replace('</head>', `    ${homeChunkTag}\n  </head>`);
      }
      const heroData = getCachedHeroData();
      if (heroData) {
        const safeHero = JSON.stringify(heroData).replace(/<\/script>/gi, '<\\/script>');
        const heroScript = `<script>window.__HERO__=${safeHero};</script>`;
        html = html.replace('</head>', `    ${heroScript}\n  </head>`);
        if (heroData.imgMobile) {
          const mobilePreload = `<link rel="preload" as="image" href="${heroData.imgMobile}" fetchpriority="high" media="(max-width: 639px)">`;
          html = html.replace('</head>', `    ${mobilePreload}\n  </head>`);
        }
        if (heroData.img) {
          const desktopPreload = `<link rel="preload" as="image" href="${heroData.img}" fetchpriority="high" media="(min-width: 640px)">`;
          html = html.replace('</head>', `    ${desktopPreload}\n  </head>`);
        }
      }
      // Inject full home page settings so React Query cache is pre-populated on
      // the client before first render — eliminates the settingsLoading blank screen.
      const homeSettings = getCachedRawPageSettings("home");
      if (homeSettings) {
        const safeSettings = JSON.stringify(homeSettings).replace(/<\/script>/gi, '<\\/script>');
        html = html.replace('</head>', `    <script>window.__HOME_SETTINGS__=${safeSettings};</script>\n  </head>`);
      }
    }

    // Неизвестный раздел каталога (/products/<slug>, например /products/1C Import)
    // раньше отдавал 200-оболочку с title главной и без canonical. Отдаём 404 и
    // noindex; SPA при этом покажет каталог, но для поисковика страницы нет.
    const unknownCategoryMatch = cleanUrl.match(/^\/products\/([^/]+)$/);
    if (unknownCategoryMatch) {
      let catSlug = unknownCategoryMatch[1];
      try { catSlug = decodeURIComponent(catSlug); } catch { /* оставить как есть */ }
      const known = knownCategorySlugs();
      if (known && !known.has(catSlug)) {
        res.status(404);
        html = html.replace(/<title>[^<]*<\/title>/, `<title>404 — Страница не найдена | ${SITE_NAME}</title>`);
        html = html.replace(/<meta name="robots" content="[^"]*"/, '<meta name="robots" content="noindex">');
      }
    }

    try {
      // --- Product page ---
      if (detectedProductSlug) {
        const meta = getCachedProductMetaBySlug(detectedProductSlug);
        if (meta && meta.title) {
          const isMerch = ["merch", "мерч"].includes(meta.category.toLowerCase());
          const title = meta.seoTitle || `${meta.title}${isMerch ? " — купить мерч" : " — купить"} | ${SITE_NAME}`;
          const desc = meta.seoDescription || [
            isMerch ? `Купить мерч ${meta.title} BOOOMERANGS` : `Купить ${meta.title} BOOOMERANGS`,
            meta.sizes.length > 0 ? `Размеры: ${meta.sizes.join(", ")}.` : "",
            "Доставка по России СДЭК.",
            meta.description ? meta.description.slice(0, 80) : "",
          ].filter(Boolean).join(" ").slice(0, 220);
          const image = meta.image.startsWith("http") ? meta.image : `${siteUrl}${meta.image}`;
          const jsonLd = buildProductJsonLd(meta, detectedProductSlug, siteUrl);
          html = injectMeta(html, {
            title,
            description: desc,
            ogImage: image,
            ogType: "product",
            canonical: `${siteUrl}/${detectedProductSlug}`,
            jsonLd,
          });
          html = injectSeoBody(html, buildProductNoscript(meta, siteUrl, detectedProductSlug));
        }
      }

      // --- Subcategory alias slugs (English, e.g. /hoodies, /sweaters) ---
      if (detectedProductSlug && SUBCATEGORY_ALIASES[detectedProductSlug]) {
        const alias = SUBCATEGORY_ALIASES[detectedProductSlug];
        const aliasTitle = `${alias.name} | Booomerangs`;
        const aliasDesc = `Купить ${alias.name.toLowerCase()} в интернет-магазине Booomerangs. Широкий выбор, доставка по России.`;
        // Ручные SEO-тексты подкатегорий лежат в page_settings.seo под ключом
        // `subcategory:<catSlug>:<публичный slug>` — ровно так их читает bot-ssr.
        // Раньше здесь искали несуществующее поле `subcategories` у category:<slug>,
        // поэтому браузер всегда получал автотекст, а робот — ручной.
        const subSeo = getSeoOverride(`subcategory:${alias.catSlug}:${detectedProductSlug}`);
        html = injectMeta(html, {
          title: subSeo.title || aliasTitle,
          description: subSeo.description || aliasDesc,
          ogImage: `${siteUrl}/og-image.png`,
          canonical: `${siteUrl}/${detectedProductSlug}`,
        });
      }

      // --- Home page ---
      if (cleanUrl === "/" || cleanUrl === "") {
        const homeJsonLd = JSON.stringify([
          {
            "@context": "https://schema.org",
            ...buildOrganizationSchema(siteUrl),
            "description": "Официальный магазин мерча российского бренда одежды и аксессуаров. Мерч Гудтаймс, Молодость внутри, Дикая мята и других артистов. Доставка по всей России.",
          },
          {
            "@context": "https://schema.org",
            "@type": "WebSite",
            "name": "Booomerangs",
            "alternateName": SITE_NAME,
            "url": `${siteUrl}/`,
            "potentialAction": {
              "@type": "SearchAction",
              "target": `${siteUrl}/products?search={search_term_string}`,
              "query-input": "required name=search_term_string",
            },
          },
        ]);
        const homeSeo = getSeoOverride("home");
        html = injectMeta(html, {
          title: homeSeo.title || DEFAULT_TITLE,
          description: homeSeo.description || "Официальный интернет-магазин BOOOMERANGS. Одежда, носки и авторский мерч, коллекции артистов и лимитированные дропы. Доставка по всей России.",
          ogImage: `${siteUrl}/og-image.png`,
          canonical: `${siteUrl}/`,
          jsonLd: homeJsonLd,
        });
        html = injectSeoBody(html, buildHomeNoscript(siteUrl));
      }

      // --- Artist/creator page: /@:slug ---
      const artistMatch = cleanUrl.match(/^\/@([a-z0-9][a-z0-9-]*)$/);
      if (artistMatch) {
        const artistSlug = artistMatch[1];
        // Технические/пустые страницы артистов (artist-N, vashana) не индексируем —
        // тот же список, что в bot-ssr (server/lib/legacy-urls.ts).
        const artistHidden = isHiddenArtistSlug(artistSlug);
        // Тот же 301, что в bot-ssr: служебные слаг-клоны не должны отдавать 200.
        const redirectTarget = artistRedirectTarget(artistSlug);
        if (redirectTarget) {
          return res.redirect(301, redirectTarget);
        }
        // Тот же прогрев, что в bot-ssr: pageSettingsCache жёстко истекает через
        // 600 с без чтения, и браузер иначе получает оболочку с title главной
        // и без canonical.
        await ensurePageSettingsCached("artist_pages");
        // getCachedArtistHeroImage нужен и для мета-тегов (fallback), и для гидратации клиента
        const artistHero = getCachedArtistHeroImage(artistSlug);
        const staticArtist = ARTISTS[artistSlug];
        // Админ-редактируемые SEO-поля артиста хранятся в page_settings("artist_pages")[slug],
        // тот же источник, что и вкладка "Артисты" в админке — приоритетнее хардкода.
        const artistPageSettings = getCachedRawPageSettings("artist_pages")?.[artistSlug];
        const artistSeoTitle = typeof artistPageSettings?.seoTitle === "string" && artistPageSettings.seoTitle.trim()
          ? artistPageSettings.seoTitle.trim() : undefined;
        const artistSeoDesc = typeof artistPageSettings?.seoDescription === "string" && artistPageSettings.seoDescription.trim()
          ? artistPageSettings.seoDescription.trim() : undefined;

        // Используем жёстко заданные данные или fallback из artist_pages в YDB
        const artistName = staticArtist?.name || artistPageSettings?.name || artistHero.name;
        const artistDesc = artistSeoDesc || staticArtist?.desc || (artistName
          ? `Официальный мерч ${artistName} — купить одежду и аксессуары с символикой артиста. Доставка по всей России.`
          : null);

        if (!artistHidden && artistName && artistDesc) {
          const title = artistSeoTitle || `Мерч ${artistName} — купить официальный мерч | ${SITE_NAME}`;
          // Hero-изображение гораздо лучше для соцсетей, чем favicon
          const artistOgImage = artistHero.img || artistHero.imgMobile || `${siteUrl}/og-image.png`;
          const jsonLd = JSON.stringify({
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            "itemListElement": [
              { "@type": "ListItem", "position": 1, "name": "Главная", "item": siteUrl },
              { "@type": "ListItem", "position": 2, "name": "Мерч", "item": `${siteUrl}/products/merch` },
              { "@type": "ListItem", "position": 3, "name": artistName, "item": `${siteUrl}/@${artistSlug}` },
            ],
          });
          html = injectMeta(html, {
            title,
            description: artistDesc,
            ogImage: artistOgImage,
            ogType: "website",
            canonical: `${siteUrl}/@${artistSlug}`,
            jsonLd,
          });
        }

        if (artistHidden) {
          // Заменяем SPA-шный тег, а не добавляем второй: два conflicting robots
          // meta в одном <head> — плохой сигнал для поисковика.
          html = html.replace(
            /<meta name="robots" content="[^"]*"[^>]*\/?>/,
            '<meta name="robots" content="noindex,nofollow">',
          );
        }

        // Inject hero data for immediate client-side use (avoids waiting for 2 API calls — already fetched above)
        if (artistHero.img || artistHero.imgMobile || artistHero.name) {
          const safeHero = JSON.stringify(artistHero).replace(/<\/script>/gi, '<\\/script>');
          html = html.replace('</head>', `    <script>window.__ARTIST_HERO__=${safeHero};</script>\n  </head>`);
        }
        // Preload hero image for LCP
        if (artistHero.imgMobile) {
          html = html.replace('</head>', `    <link rel="preload" as="image" href="${artistHero.imgMobile}" fetchpriority="high" media="(max-width: 1023px)">\n  </head>`);
        }
        if (artistHero.img) {
          const mq = artistHero.imgMobile ? ' media="(min-width: 1024px)"' : '';
          html = html.replace('</head>', `    <link rel="preload" as="image" href="${artistHero.img}" fetchpriority="high"${mq}>\n  </head>`);
        }
      }

      // --- Category page: /products/:catSlug ---
      const catMatch = cleanUrl.match(/^\/products\/([a-z0-9][a-z0-9-]*)$/);
      if (catMatch) {
        const catSlug = catMatch[1];
        const cat = CATEGORIES[catSlug];
        if (cat) {
          const catSeo = getSeoOverride(`category:${catSlug}`);
          const title = catSeo.title || cat.title || `${cat.name} — купить в интернет-магазине | ${SITE_NAME}`;
          const catDesc = catSeo.description || cat.desc;

          const breadcrumb = {
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            "itemListElement": [
              { "@type": "ListItem", "position": 1, "name": "Главная", "item": siteUrl },
              { "@type": "ListItem", "position": 2, "name": "Каталог", "item": `${siteUrl}/products` },
              { "@type": "ListItem", "position": 3, "name": cat.name, "item": `${siteUrl}/products/${catSlug}` },
            ],
          };

          const socksFaq = catSlug === "socks" ? {
            "@context": "https://schema.org",
            "@type": "FAQPage",
            "mainEntity": [
              { "@type": "Question", "name": "Какой состав у носков BOOOMERANGS?", "acceptedAnswer": { "@type": "Answer", "text": "Хлопок 75%, полиамид 17%, эластан 8%. Мягкие, комфортные, держат форму и цвет после стирки." } },
              { "@type": "Question", "name": "Какие размеры носков есть в наличии?", "acceptedAnswer": { "@type": "Answer", "text": "Носки BOOOMERANGS выпускаются в двух размерах: 34–39 (женские) и 40–45 (мужские). На странице каждой модели указан доступный размер." } },
              { "@type": "Question", "name": "Можно ли купить носки с необычным принтом оптом?", "acceptedAnswer": { "@type": "Answer", "text": "Да, для оптовых покупателей действуют специальные условия. Зарегистрируйтесь в разделе «Оптовым покупателям» или свяжитесь с нами." } },
              { "@type": "Question", "name": "Как ухаживать за носками с принтом?", "acceptedAnswer": { "@type": "Answer", "text": "Стирать при температуре до 30°C, не использовать отбеливатель, сушить без отжима. Так принт сохранится дольше." } },
              { "@type": "Question", "name": "Сколько идёт доставка носков по России?", "acceptedAnswer": { "@type": "Answer", "text": "Доставка СДЭК — 2–7 дней в зависимости от региона. Отправляем по всей России." } },
            ],
          } : null;

          const merchFaq = catSlug === "merch" ? {
            "@context": "https://schema.org",
            "@type": "FAQPage",
            "mainEntity": [
              { "@type": "Question", "name": "Как купить мерч артиста на BOOOMERANGS?", "acceptedAnswer": { "@type": "Answer", "text": "Выберите артиста в каталоге, добавьте товар в корзину и оформите заказ. Оплата картой, СБП или Т-Pay. Доставка по всей России." } },
              { "@type": "Question", "name": "Мерч какихартистов продаётся на BOOOMERANGS?", "acceptedAnswer": { "@type": "Answer", "text": "BOOOMERANGS — официальный производитель мерча ГУДТАЙМС, Молодость внутри, Дикая Мята, Драгни, МультFильмы и других российских артистов." } },
              { "@type": "Question", "name": "Можно ли заказать мерч на заказ с логотипом?", "acceptedAnswer": { "@type": "Answer", "text": "Да. BOOOMERANGS производит мерч на заказ для брендов, артистов и мероприятий. Полный цикл: дизайн, производство, доставка. Подробнее на странице «Мерч на заказ»." } },
              { "@type": "Question", "name": "Из чего сделан мерч BOOOMERANGS?", "acceptedAnswer": { "@type": "Answer", "text": "Собственное производство полного цикла. Футболки — 100% хлопок или двухнитка. Носки — хлопок 75%. Контроль качества каждой партии." } },
            ],
          } : null;

          const schemas = [breadcrumb, socksFaq, merchFaq].filter(Boolean);
          const jsonLd = JSON.stringify(schemas.length === 1 ? schemas[0] : schemas);

          html = injectMeta(html, {
            title,
            description: catDesc,
            ogImage: `${siteUrl}/og-image.png`,
            ogType: "website",
            canonical: `${siteUrl}/products/${catSlug}`,
            jsonLd,
          });
          html = injectSeoBody(html, buildCategoryNoscript(catSlug, cat.name, catDesc, siteUrl));
        }
      }

      // --- Catalog page: /products ---
      if (cleanUrl === "/products") {
        const jsonLd = JSON.stringify({
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          "itemListElement": [
            { "@type": "ListItem", "position": 1, "name": "Главная", "item": siteUrl },
            { "@type": "ListItem", "position": 2, "name": "Каталог", "item": `${siteUrl}/products` },
          ],
        });
        html = injectMeta(html, {
          title: `Каталог — одежда и аксессуары | ${SITE_NAME}`,
          description: "Каталог BOOOMERANGS — одежда с авторскими принтами, мерч артистов, носки, аксессуары. Доставка по всей России.",
          ogImage: `${siteUrl}/og-image.png`,
          canonical: `${siteUrl}/products`,
          jsonLd,
        });
        html = injectSeoBody(html, buildCatalogNoscript(siteUrl));
      }

      // --- Merch na zakaz page ---
      if (cleanUrl === "/merch-na-zakaz") {
        const merchOrderJsonLd = JSON.stringify([
          {
            "@context": "https://schema.org",
            "@type": "LocalBusiness",
            "name": `${SITE_NAME} (Booomerangs)`,
            "url": siteUrl,
            "image": `${siteUrl}/og-image.png`,
            "description": "Производство мерча на заказ под ключ: футболки, худи, носки, аксессуары с авторскими принтами. Работаем по всей России.",
            "address": { "@type": "PostalAddress", "addressLocality": "Тула", "addressRegion": "Тульская область", "addressCountry": "RU" },
            "areaServed": "RU",
            "priceRange": "от 180 ₽",
            "sameAs": [
              "https://vk.com/bmgbrand",
              "https://t.me/bmg_booomerangs",
            ],
          },
          {
            "@context": "https://schema.org",
            "@type": "WebPage",
            "name": "Мерч на заказ — BOOOMERANGS",
            "url": `${siteUrl}/merch-na-zakaz`,
            "speakable": {
              "@type": "SpeakableSpecification",
              "cssSelector": ["#merch-hero-desc", "#merch-faq"],
            },
          },
          {
            "@context": "https://schema.org",
            "@type": "Service",
            "name": "Создание мерча на заказ",
            "provider": { "@type": "Organization", "name": SITE_NAME, "url": siteUrl, "address": { "@type": "PostalAddress", "addressLocality": "Тула", "addressCountry": "RU" } },
            "description": "Производство мерча на заказ под ключ: футболки, худи, носки, аксессуары с авторскими принтами. Работаем по всей России. Футболки и худи — от 1 штуки, носки — от 50 пар на артикул. Разработка дизайна бесплатно.",
            "areaServed": "RU",
            "serviceType": "Производство мерча",
            "offers": [
              { "@type": "Offer", "name": "Носки с принтом на заказ", "priceCurrency": "RUB", "price": "180", "description": "Носки с принтом от 180 ₽/пара при тираже от 50 пар на артикул. 200+ дизайнов." },
              { "@type": "Offer", "name": "Футболки на заказ", "priceCurrency": "RUB", "price": "900", "description": "Футболки с принтом от 900 ₽ при тираже от 1 штуки. 100% хлопок." },
              { "@type": "Offer", "name": "Худи на заказ", "priceCurrency": "RUB", "price": "1800", "description": "Худи и свитшоты от 1 800 ₽ при тираже от 1 штуки. Трёхнитка." },
              { "@type": "Offer", "name": "Брюки и джоггеры на заказ", "priceCurrency": "RUB", "price": "1500", "description": "Брюки и джоггеры от 1 500 ₽." },
              { "@type": "Offer", "name": "Корпоративный мерч", "priceCurrency": "RUB", "price": "180", "description": "Мерч для компаний, мероприятий, фестивалей. Брендирование под ключ." },
            ],
          },
          {
            "@context": "https://schema.org",
            "@type": "FAQPage",
            "mainEntity": [
              { "@type": "Question", "name": "Какой минимальный тираж для мерча на заказ?", "acceptedAnswer": { "@type": "Answer", "text": "Носки — от 50 пар на артикул, футболки и худи — от 1 штуки, аксессуары — от 30 единиц. Для больших тиражей действуют скидки." } },
              { "@type": "Question", "name": "Сколько стоит мерч на заказ?", "acceptedAnswer": { "@type": "Answer", "text": "Носки с принтом — от 180 ₽/пара, футболки — от 900 ₽, худи — от 1 800 ₽, брюки — от 1 500 ₽. Точный расчёт делаем индивидуально." } },
              { "@type": "Question", "name": "Вы помогаете с разработкой дизайна мерча?", "acceptedAnswer": { "@type": "Answer", "text": "Да. Разработаем дизайн с нуля или адаптируем ваши материалы. Включено в стоимость при тиражах от 50 единиц." } },
              { "@type": "Question", "name": "Сколько времени занимает производство мерча?", "acceptedAnswer": { "@type": "Answer", "text": "Носки — от 10 рабочих дней. Одежда — 2–4 недели с момента согласования макета. Срочные заказы обсуждаются отдельно." } },
              { "@type": "Question", "name": "Вы работаете с физическими лицами и блогерами?", "acceptedAnswer": { "@type": "Answer", "text": "Да. Работаем с физлицами, ИП, ООО, блогерами, музыкантами и организаторами мероприятий. Среди клиентов: Гудтаймс, Молодость внутри, Дикая Мята." } },
              { "@type": "Question", "name": "Можно ли заказать мерч с моим логотипом?", "acceptedAnswer": { "@type": "Answer", "text": "Да. Предоставьте логотип в векторном формате (AI, EPS, SVG) или хорошем разрешении — подготовим макет. Если фирменного стиля нет — разработаем с нуля." } },
              { "@type": "Question", "name": "Вы доставляете мерч по всей России?", "acceptedAnswer": { "@type": "Answer", "text": "Да, отправляем по всей России через СДЭК. Для крупных тиражей возможна доставка паллетами через транспортные компании." } },
              { "@type": "Question", "name": "Что такое корпоративный мерч и как его заказать?", "acceptedAnswer": { "@type": "Answer", "text": "Корпоративный мерч — брендированная одежда и аксессуары с логотипом компании. Подходит для сотрудников, мероприятий и подарков. Оставьте заявку — менеджер свяжется в течение 24 часов." } },
            ],
          },
          {
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            "itemListElement": [
              { "@type": "ListItem", "position": 1, "name": "Главная", "item": siteUrl },
              { "@type": "ListItem", "position": 2, "name": "Мерч на заказ", "item": `${siteUrl}/merch-na-zakaz` },
            ],
          },
        ]);
        const merchSeo = getSeoOverride("merch_order");
        html = injectMeta(html, {
          title: merchSeo.title || MERCH_ORDER_SEO_DEFAULT.title,
          description: merchSeo.description || MERCH_ORDER_SEO_DEFAULT.description,
          ogImage: `${siteUrl}/og-image.png`,
          ogType: "website",
          canonical: `${siteUrl}/merch-na-zakaz`,
          jsonLd: merchOrderJsonLd,
        });
      }

      // --- Partner program landing (public hub) ---
      if (cleanUrl === "/partner") {
        const partnerJsonLd = JSON.stringify([
          {
            "@context": "https://schema.org",
            "@type": "Service",
            "name": "Партнёрская программа BOOOMERANGS",
            "description": "Зарабатывайте 15–25% комиссии, рекомендуя одежду российского бренда BOOOMERANGS. Программа для самозанятых, ИП и юридических лиц. Выплаты без минимальной суммы за 5 рабочих дней.",
            "provider": { "@type": "Organization", "name": SITE_NAME, "url": siteUrl },
            "areaServed": "RU",
            "serviceType": "Партнёрская программа",
            "audience": { "@type": "Audience", "audienceType": "Самозанятые, ИП, юридические лица, блогеры, артисты, бренды" },
            "offers": { "@type": "Offer", "description": "Комиссия 15–25% с каждого оплаченного заказа по реферальной ссылке", "priceCurrency": "RUB" },
          },
          {
            "@context": "https://schema.org",
            "@type": "FAQPage",
            "mainEntity": [
              { "@type": "Question", "name": "Сколько можно заработать в партнёрской программе BOOOMERANGS?", "acceptedAnswer": { "@type": "Answer", "text": "Комиссия от 15% до 25% с каждого оплаченного заказа. Процент растёт с объёмом продаж за месяц. Потолка нет." } },
              { "@type": "Question", "name": "Кто может стать партнёром BOOOMERANGS?", "acceptedAnswer": { "@type": "Answer", "text": "Самозанятый, индивидуальный предприниматель или юридическое лицо. Регистрация занимает несколько минут." } },
              { "@type": "Question", "name": "Как работает реферальная ссылка?", "acceptedAnswer": { "@type": "Answer", "text": "Вы получаете уникальную ссылку и промокод. С каждого заказа по вашей ссылке начисляется комиссия в личном кабинете." } },
              { "@type": "Question", "name": "Есть ли минимальная сумма для вывода комиссии?", "acceptedAnswer": { "@type": "Answer", "text": "Минимальной суммы нет. После 14-дневного холда выплатим на карту или расчётный счёт за 5 рабочих дней." } },
              { "@type": "Question", "name": "Что такое партнёрская программа для блогеров BOOOMERANGS?", "acceptedAnswer": { "@type": "Answer", "text": "Блогеры и артисты получают персональную страницу на booomerangs.ru/@slug, витрину мерча и договорной процент комиссии." } },
              { "@type": "Question", "name": "Когда я получу деньги после продажи?", "acceptedAnswer": { "@type": "Answer", "text": "После оплаты покупателем начинается 14-дневный холд. После его окончания средства доступны к выводу — выплата за 5 рабочих дней." } },
            ],
          },
          {
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            "itemListElement": [
              { "@type": "ListItem", "position": 1, "name": "Главная", "item": siteUrl },
              { "@type": "ListItem", "position": 2, "name": "Партнёрская программа", "item": `${siteUrl}/partner` },
            ],
          },
        ]);
        const partnerSeo = getSeoOverride("partner_register");
        html = injectMeta(html, {
          title: partnerSeo.title || PARTNER_REGISTER_SEO_DEFAULT.title,
          description: partnerSeo.description || PARTNER_REGISTER_SEO_DEFAULT.description,
          ogImage: `${siteUrl}/og-partner.png`,
          ogType: "website",
          canonical: `${siteUrl}/partner`,
          jsonLd: partnerJsonLd,
        });
        html = injectSeoBody(html, buildPartnerNoscript());
      }

      // --- Partner register/login forms (not for search engines) ---
      if (cleanUrl === "/partner/register" || cleanUrl === "/partner/login") {
        const isLogin = cleanUrl === "/partner/login";
        html = injectMeta(html, {
          title: isLogin ? `Вход для партнёров | ${SITE_NAME}` : `Регистрация партнёра | ${SITE_NAME}`,
          description: isLogin
            ? "Вход в личный кабинет партнёра BOOOMERANGS."
            : "Регистрация в партнёрской программе BOOOMERANGS: реферальная комиссия 15–25% и авторский мерч для артистов.",
          ogImage: `${siteUrl}/og-partner.png`,
          ogType: "website",
          canonical: `${siteUrl}/partner`,
        });
        html = html.replace('</head>', '  <meta name="robots" content="noindex,follow">\n  </head>');
      }

      // --- Wholesale program landing (public hub) ---
      if (cleanUrl === "/wholesale") {
        const wholesaleJsonLd = JSON.stringify([
          {
            "@context": "https://schema.org",
            "@type": "Service",
            "name": "Оптовые продажи BOOOMERANGS",
            "description": "Оптовые поставки носков и одежды BOOOMERANGS. Минимальный заказ: носки от 5 000 ₽, одежда от 10 000 ₽. Собственное производство, маркировка «Честный знак», доставка СДЭК, ПЭК, Деловые линии, Байкал, Почта России.",
            "provider": { "@type": "Organization", "name": SITE_NAME, "url": siteUrl },
            "areaServed": "RU",
            "serviceType": "Оптовые продажи",
            "audience": { "@type": "Audience", "audienceType": "Индивидуальные предприниматели, юридические лица" },
            "offers": { "@type": "Offer", "description": "Специальные оптовые цены после одобрения заявки", "priceCurrency": "RUB" },
          },
          {
            "@context": "https://schema.org",
            "@type": "FAQPage",
            "mainEntity": [
              { "@type": "Question", "name": "Какая минимальная сумма оптового заказа?", "acceptedAnswer": { "@type": "Answer", "text": "Носки — от 5 000 ₽ (от 2 штук на один артикул), одежда — от 10 000 ₽." } },
              { "@type": "Question", "name": "Кто может стать оптовым покупателем BOOOMERANGS?", "acceptedAnswer": { "@type": "Answer", "text": "Индивидуальные предприниматели и юридические лица. Заполните заявку — одобрение занимает около 15 минут." } },
              { "@type": "Question", "name": "Вы работаете с маркировкой «Честный знак»?", "acceptedAnswer": { "@type": "Answer", "text": "Да, поставляем товар с кодами маркировки «Честный знак»." } },
              { "@type": "Question", "name": "Как вы отправляете оптовые заказы?", "acceptedAnswer": { "@type": "Answer", "text": "СДЭК, ПЭК, Деловые линии, Байкал и Почта России." } },
              { "@type": "Question", "name": "Есть ли специальные оптовые цены?", "acceptedAnswer": { "@type": "Answer", "text": "Да. После одобрения заявки вы получаете доступ к оптовому кабинету со специальными ценами и персональным менеджером." } },
            ],
          },
          {
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            "itemListElement": [
              { "@type": "ListItem", "position": 1, "name": "Главная", "item": siteUrl },
              { "@type": "ListItem", "position": 2, "name": "Оптовые продажи", "item": `${siteUrl}/wholesale` },
            ],
          },
        ]);
        const wholesaleSeo = getSeoOverride("wholesale_register");
        html = injectMeta(html, {
          title: wholesaleSeo.title || `Оптовые продажи — носки и одежда | ${SITE_NAME}`,
          description: wholesaleSeo.description || "Оптовые поставки носков и одежды BOOOMERANGS. Носки от 5 000 ₽, одежда от 10 000 ₽. Собственное производство в Туле, маркировка «Честный знак», доставка по России.",
          ogImage: `${siteUrl}/og-image.png`,
          ogType: "website",
          canonical: `${siteUrl}/wholesale`,
          jsonLd: wholesaleJsonLd,
        });
        html = injectSeoBody(html, buildWholesaleNoscript());
      }

      // --- Wholesale register/profile (not for search engines) ---
      if (cleanUrl === "/wholesale/register" || cleanUrl === "/wholesale/profile") {
        const isProfile = cleanUrl === "/wholesale/profile";
        html = injectMeta(html, {
          title: isProfile ? `Оптовый кабинет | ${SITE_NAME}` : `Регистрация оптового покупателя | ${SITE_NAME}`,
          description: isProfile
            ? "Оптовый кабинет BOOOMERANGS."
            : "Регистрация оптового покупателя BOOOMERANGS: специальные цены для ИП и юридических лиц.",
          ogImage: `${siteUrl}/og-image.png`,
          ogType: "website",
          canonical: `${siteUrl}/wholesale`,
        });
        html = html.replace('</head>', '  <meta name="robots" content="noindex,follow">\n  </head>');
      }

      // --- Static pages ---
      const STATIC_PAGES: Record<string, { title: string; description: string }> = {
        "/about": {
          title: `О бренде | ${SITE_NAME}`,
          description: "BOOOMERANGS — российский бренд одежды с авторскими принтами из Тулы. Узнайте нашу историю, ценности и команду.",
        },
        "/faq": {
          title: `Вопросы и ответы | ${SITE_NAME}`,
          description: "Ответы на частые вопросы о заказах, доставке, оплате и возврате в интернет-магазине BOOOMERANGS.",
        },
        "/contacts": {
          title: `Контакты | ${SITE_NAME}`,
          description: "Контактная информация BOOOMERANGS. Свяжитесь с нами по вопросам заказов, сотрудничества и оптовых закупок.",
        },
        "/vacancies": {
          title: `Вакансии | ${SITE_NAME}`,
          description: "Открытые вакансии в команду BOOOMERANGS. Присоединяйтесь к нашему бренду одежды с авторскими принтами.",
        },
        "/terms": {
          title: `Условия использования | ${SITE_NAME}`,
          description: "Условия использования сайта и интернет-магазина BOOOMERANGS.",
        },
        "/privacy": {
          title: `Политика конфиденциальности | ${SITE_NAME}`,
          description: "Политика конфиденциальности и обработки персональных данных интернет-магазина BOOOMERANGS.",
        },
        "/links": {
          title: `Ссылки | ${SITE_NAME}`,
          description: "Официальные ссылки и социальные сети бренда BOOOMERANGS.",
        },
        "/concept": {
          title: `Концепция | ${SITE_NAME}`,
          description: "Концепция и философия бренда BOOOMERANGS — российский бренд одежды с авторскими принтами.",
        },
        "/blog": {
          title: "Блог BOOOMERANGS - одежда, стиль, мерч и производство",
          description: "Блог BOOOMERANGS об одежде и мерче: гайды по материалам и посадке, новые коллекции и коллаборации с артистами и фестивалями, производство одежды, мерч на заказ и истории бренда BOOOMERANGS.",
        },
        "/wholesale-register": {
          title: `Оптовые закупки — регистрация | ${SITE_NAME}`,
          description: "Регистрация оптового покупателя BOOOMERANGS. Специальные цены и условия для бизнеса.",
        },
      };

      const staticPage = STATIC_PAGES[cleanUrl];
      if (staticPage) {
        // Админ-SEO (ключ "static:...") перекрывает хардкод — как в bot-ssr, чтобы
        // HTML-оболочка для людей и робот-рендер показывали одни и те же title/description.
        const staticSeoOverride = getSeoOverride(`static:${cleanUrl.replace(/^\//, "")}`);
        let staticJsonLd: string | undefined;
        if (cleanUrl === "/faq") {
          staticJsonLd = JSON.stringify({
            "@context": "https://schema.org",
            "@type": "FAQPage",
            "mainEntity": getFaqItems().map(item => ({
              "@type": "Question",
              "name": item.question,
              "acceptedAnswer": { "@type": "Answer", "text": item.answer },
            })),
          });
        }
        html = injectMeta(html, {
          title: staticSeoOverride.title || staticPage.title,
          description: staticSeoOverride.description || staticPage.description,
          ogImage: `${siteUrl}/og-image.png`,
          canonical: `${siteUrl}${cleanUrl}`,
          jsonLd: staticJsonLd,
        });

        if (cleanUrl === "/faq") {
          html = injectSeoBody(html, buildFaqNoscript());
        } else if (cleanUrl === "/about") {
          html = injectSeoBody(html, buildAboutNoscript());
        } else if (cleanUrl === "/vacancies") {
          html = injectSeoBody(html, buildVacanciesNoscript());
        } else if (cleanUrl === "/blog") {
          // Ссылки на статьи в noscript-блоке строятся из blog_pages: на
          // промахе кэша прогреваем его, чтобы список не остался без ссылок.
          await ensurePageSettingsCached("blog_pages");
          html = injectSeoBody(html, buildBlogListNoscript(siteUrl));
        }
      }

      // --- Статья блога /blog/{id}: уникальные мета, H1, текст, canonical без JS ---
      const blogArticleId = parseBlogIndex(cleanUrl.match(/^\/blog\/([^/]+)\/?$/)?.[1]);
      if (blogArticleId !== null) {
        // Существующая статья не должна отдавать 404 из-за пустого кэша
        // page settings: на промахе точечно прогреваем blog_pages из YDB.
        await ensurePageSettingsCached("blog_pages");
        const post = resolveBlogPostForSsr(
          getCachedRawPageSettings("blog_pages") as Record<string, any> | null,
          (getCachedRawPageSettings("home") as Record<string, any> | null)?.blog?.items,
          blogArticleId,
        );
        if (post) {
          const url = `${siteUrl}/blog/${post.id}`;
          const image = post.image
            ? (post.image.startsWith("http") ? post.image : `${siteUrl}${post.image}`)
            : `${siteUrl}/og-image.png`;
          html = injectMeta(html, {
            title: blogPageTitle(post),
            description: blogDescriptionFor(post),
            ogImage: image,
            ogType: "article",
            canonical: url,
            jsonLd: JSON.stringify([
              buildBlogPostJsonLd(post, { url, siteUrl }),
              buildBlogBreadcrumbJsonLd(post, { url, siteUrl }),
            ]),
          });
          html = injectSeoBody(html, buildBlogPostNoscript(post, siteUrl));
        } else {
          // Статьи нет или она скрыта — 404 + noindex (пустышку роботу не отдаём).
          isValidRoute = false;
        }
      }
    } catch (e) {
      logError("[Static] Meta injection error:", e);
    }

    res.setHeader('Content-Type', 'text/html; charset=utf-8');

    if (!isValidRoute) {
      // 404 должна выглядеть как 404, а не как главная с её title/description.
      html = html.replace(/<title>[^<]*<\/title>/, `<title>404 — Страница не найдена | ${SITE_NAME}</title>`);
      html = html.replace(
        /<meta name="description" content="[^"]*"/,
        '<meta name="description" content="Такой страницы нет. Возможно, ссылка устарела — вернитесь в каталог."',
      );
      html = html.replace('</head>', '  <meta name="robots" content="noindex,nofollow">\n  </head>');
      res.status(404);
    }

    res.send(html);
  });
}
