/**
 * Demo store generator — "Larch & Co.", a fictional Montreal
 * outdoor-goods shop with Shopify-shaped URLs (/products/…,
 * /collections/…, /pages/…), a sitemap and a robots.txt.
 *
 * Every page is built clean EXCEPT the planted issues the demo needs
 * Store Doctor to find (SPEC.md acceptance criteria):
 *
 *   1. Broken link on a product page   → /products/wool-beanie links
 *      to /products/merino-scarf, which does not exist (404).
 *   2. Product with no meta description → /products/canvas-tote
 *   3. ~2 MB hero image                 → the canvas tote's hero PNG
 *   4. 30 pages missing alt text        → 30 of the 32 product pages
 *   5. JS error (Tier 2)                → the tote's reviews widget script
 *      throws: the "broken app" every Shopify merchant has met
 *   6. Mobile overflow (Tier 2)         → a fixed-width promo banner on
 *      /collections/camp is wider than a phone screen
 *
 * Clean pages are validated against the checker thresholds at build
 * time, so a copy edit can't silently add demo noise.
 *
 *   node demo-store/build.mjs [outDir] [origin]
 *     outDir default: demo-store/dist
 *     origin default: the Vercel deployment URL, else http://127.0.0.1:4321
 *
 * Sitemap <loc>s must be absolute (sitemaps.org), so the origin the
 * store will be served from is baked in at build time.
 *
 * Zero dependencies: images are real PNGs written with node:zlib.
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

export const STORE_NAME = "Larch & Co.";

export const PLANTED = {
  brokenLinkPage: "/products/wool-beanie",
  brokenLinkTarget: "/products/merino-scarf",
  noMetaPage: "/products/canvas-tote",
  heroImage: "/images/canvas-tote-hero.png",
  altMissingCount: 30,
  // Tier 2 only — a real browser is needed to see these:
  jsErrorPage: "/products/canvas-tote", // a broken reviews-app script throws
  overflowPage: "/collections/camp", // a fixed-width promo banner overflows at 390px
};

// ---------------------------------------------------------------- data

/** [handle, name, price, collection, rgb, two product-specific sentences] */
const PRODUCTS = [
  ["wool-beanie", "Wool Beanie", 38, "accessories", [120, 72, 52], "Knit from undyed Quebec wool with a deep folded cuff that covers the ears on the coldest mornings. The rib holds its shape wash after wash."],
  ["canvas-tote", "Canvas Tote", 42, "accessories", [196, 170, 120], "Cut from 18 oz waxed canvas with leather handles riveted at four points so it carries groceries or a laptop without sagging. An inner pocket keeps keys in reach."],
  ["flannel-shirt", "Flannel Overshirt", 89, "apparel", [150, 40, 40], "Brushed on both sides for real warmth, with two chest pockets and a relaxed cut that layers over a hoodie. Corozo buttons hold up to years of wear."],
  ["down-vest", "Packable Down Vest", 129, "apparel", [40, 60, 90], "Filled with 650 fill responsibly sourced down and packs into its own pocket. A wind-resistant shell sheds light snow on the walk to the metro."],
  ["trail-socks", "Merino Trail Socks", 24, "apparel", [90, 110, 80], "A cushioned merino blend that stays warm when wet and resists odour on multi-day trips. The heel is reinforced where boots rub."],
  ["camp-mug", "Enamel Camp Mug", 22, "camp", [230, 230, 220], "A steel mug with a speckled enamel finish that goes straight from the camp stove to the table. It holds 350 ml of coffee."],
  ["cast-iron-pan", "Cast Iron Skillet", 74, "camp", [50, 50, 50], "A 10 inch skillet seasoned with flax oil and ready for the campfire or the kitchen. The long handle keeps your hand away from the coals."],
  ["wool-blanket", "Striped Wool Blanket", 149, "camp", [170, 60, 50], "Woven from heavy virgin wool in a classic four-stripe pattern that keeps you warm by the lake. It measures 150 by 200 cm."],
  ["hatchet", "Forest Hatchet", 96, "camp", [110, 80, 50], "A hand-forged head on a hickory handle, balanced for splitting kindling at the campsite. A leather sheath protects the edge in your pack."],
  ["headlamp", "Rechargeable Headlamp", 49, "camp", [240, 180, 40], "Throws 400 lumens on high and charges over USB-C in two hours. A red mode keeps your night vision on late hikes."],
  ["dry-bag", "Roll-Top Dry Bag", 34, "accessories", [40, 120, 140], "Welded seams and a triple roll-top keep gear dry on canoe trips. The 20 litre size fits a sleeping bag and a change of clothes."],
  ["rain-shell", "Three-Layer Rain Shell", 219, "apparel", [30, 90, 70], "A breathable three-layer membrane with taped seams and pit zips for steep climbs. The hood adjusts with one hand and fits over a helmet."],
  ["fleece-pullover", "Grid Fleece Pullover", 79, "apparel", [200, 120, 60], "A grid-backed fleece that traps heat but breathes when you move fast on cold trails. The half zip vents quickly on climbs."],
  ["leather-gloves", "Lined Leather Gloves", 58, "accessories", [130, 90, 60], "Goatskin palms with a soft wool lining that stays warm while you split wood or shovel the driveway. Pull tabs make them easy to put on."],
  ["camp-chair", "Folding Camp Chair", 89, "camp", [70, 90, 60], "An aluminium frame with a canvas seat that folds flat and weighs 2 kg. It holds up to 120 kg on uneven ground."],
  ["water-bottle", "Insulated Water Bottle", 36, "camp", [60, 100, 160], "Double-wall steel keeps water cold for 24 hours and tea hot for 12. The wide mouth fits ice cubes and a cleaning brush."],
  ["map-case", "Waterproof Map Case", 19, "accessories", [220, 200, 80], "A clear welded case that keeps paper maps readable in the rain. A neck cord leaves both hands free on the portage."],
  ["wool-scarf", "Herringbone Wool Scarf", 54, "accessories", [100, 100, 110], "A soft lambswool herringbone weave, long enough to wrap twice in a February wind. Fringed ends finish it off."],
  ["hiking-pants", "Stretch Hiking Pants", 99, "apparel", [80, 80, 70], "A four-way stretch fabric with a water-repellent finish and zippered thigh pockets. A gusseted crotch lets you scramble over rocks."],
  ["thermal-top", "Merino Base Layer Top", 85, "apparel", [40, 40, 60], "A 200 gsm merino base layer that regulates warmth from ski hills to camp mornings. Flatlock seams prevent chafing under a pack."],
  ["camp-lantern", "Solar Camp Lantern", 44, "camp", [250, 210, 120], "Charges by solar panel or USB and lights a whole tent for a full evening. It collapses flat to fit in a pocket."],
  ["fire-starter", "Ferro Fire Starter", 16, "camp", [150, 150, 150], "A ferrocerium rod that throws hot sparks in wind and rain for thousands of strikes. The striker doubles as a bottle opener."],
  ["sleeping-pad", "Insulated Sleeping Pad", 139, "camp", [200, 80, 40], "Self-inflating foam with an R value of 4 for shoulder-season nights on cold ground. It rolls into a compact stuff sack."],
  ["trekking-poles", "Carbon Trekking Poles", 119, "camp", [30, 30, 30], "Carbon shafts with cork grips that save your knees on long descents. Flick locks adjust the length in seconds."],
  ["wool-cap", "Waxed Cotton Cap", 39, "accessories", [90, 70, 50], "A six-panel cap in waxed cotton that sheds drizzle and softens with age. A leather strap adjusts the fit."],
  ["field-jacket", "Waxed Field Jacket", 249, "apparel", [70, 80, 50], "A waxed cotton jacket with a corduroy collar and four bellows pockets for field days. It can be re-waxed to last for decades."],
  ["camp-knife", "Folding Camp Knife", 64, "camp", [140, 140, 150], "A stainless blade with a walnut handle and a liner lock for food prep at camp. It folds to 11 cm for a pocket."],
  ["pack-25l", "Everyday 25L Pack", 139, "accessories", [50, 70, 60], "A 25 litre pack in recycled nylon with a padded laptop sleeve and a side bottle pocket. Load lifters keep heavy days comfortable."],
  ["wool-mittens", "Boiled Wool Mittens", 46, "accessories", [160, 50, 60], "Boiled wool is dense and wind-resistant, so these mittens stay warm without bulk. A fleece lining adds softness."],
  ["camp-stove", "Compact Camp Stove", 69, "camp", [180, 180, 190], "A canister stove that boils a litre of water in under four minutes. Folding arms tuck into its case beside a fuel can."],
  ["rain-hat", "Wide-Brim Rain Hat", 48, "accessories", [60, 80, 100], "A waterproof wide-brim hat that keeps rain off your neck on wet portages. A chin cord holds it on in the wind."],
  ["wool-socks", "Ragg Wool Socks", 21, "apparel", [150, 140, 130], "Thick ragg wool knit in Quebec for boots, cabins and long winter evenings. They are built to be darned, not replaced."],
];

/** Products that keep their alt text (everything else is planted). */
const ALT_KEPT = new Set(["flannel-shirt", "rain-shell"]);

const COLLECTIONS = [
  ["all", "All Products", "Every piece we make and stock, from wool beanies to cast iron, chosen for Canadian winters and summers on the water. Shipped free across Canada over $100."],
  ["camp", "Camp Gear", "Stoves, skillets, lanterns and blankets for the campsite and the cottage, built to last for many seasons. Shipped free across Canada over $100 from our shop."],
];

const INFO_PAGES = [
  ["about", "About Larch & Co. — Outdoor Goods from Montreal", "Larch & Co. is a small Montreal shop making and choosing outdoor goods built to last, from wool beanies to cast iron. Learn who we are and how we work.", "About us", "We started Larch & Co. in a Mile End workshop in 2019 with one idea: outdoor gear should be repaired, not replaced. Everything we sell is chosen for Quebec winters and summers on the water."],
  ["shipping", "Shipping Information — Free Over $100 | Larch & Co.", "Larch & Co. ships across Canada from Montreal. Orders over $100 ship free, most arrive in two to five business days, and every order is fully tracked.", "Shipping", "Orders over $100 ship free anywhere in Canada. Orders under $100 ship for a flat $9. Most orders arrive in two to five business days, and every parcel is tracked from our door to yours."],
  ["returns", "Returns and Exchanges — 30 Days | Larch & Co. Montreal", "Not the right fit? Return or exchange any unused Larch & Co. item within 30 days for a full refund. Exchanges ship free and refunds land within five days.", "Returns & exchanges", "Return any unused item within 30 days for a full refund. Exchanges ship free. Start a return by email and we will send a prepaid label; refunds land within five business days of the item reaching us."],
];

// ---------------------------------------------------------------- png

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** Encode an RGB PNG; pixel(x, y) returns [r, g, b]. */
function png(width, height, pixel, level = 9) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let o = 0;
  for (let y = 0; y < height; y++) {
    raw[o++] = 0; // filter: none
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y);
      raw[o++] = r;
      raw[o++] = g;
      raw[o++] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));

/** Soft vertical gradient in the product colour — compresses to a few KB. */
function productImage([r, g, b], size = 600) {
  return png(size, size, (x, y) => {
    const t = y / size;
    return [clamp(r + 50 * (1 - t)), clamp(g + 50 * (1 - t)), clamp(b + 50 * (1 - t))];
  });
}

/** Deterministic PRNG so every build produces the same bytes. */
function mulberry32(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Planted: a photographic-grain hero exported as PNG — ~2 MB. */
function oversizedHero([r, g, b]) {
  const rand = mulberry32(42);
  const w = 1200;
  const h = 640;
  return png(w, h, (x, y) => {
    const t = (x + y) / (w + h);
    const n = () => (rand() - 0.5) * 90;
    return [clamp(r * (0.6 + 0.5 * t) + n()), clamp(g * (0.6 + 0.5 * t) + n()), clamp(b * (0.6 + 0.5 * t) + n())];
  }, 6);
}

// ---------------------------------------------------------------- html

const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const CSS = `
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,sans-serif;color:#2b2a28;background:#f7f3ec;line-height:1.55}
a{color:inherit}header,footer{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:12px 20px;background:#fff;border-bottom:1px solid #e5dfd4}
footer{border-top:1px solid #e5dfd4;border-bottom:0;margin-top:48px;font-size:15px}
header a,footer a{display:inline-flex;align-items:center;min-height:48px;padding:0 10px;text-decoration:none}
.brand{font-family:Georgia,serif;font-size:22px;margin-right:auto}
main{max-width:960px;margin:0 auto;padding:24px 20px}img{max-width:100%;height:auto;display:block;border-radius:6px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:20px}
.card{background:#fff;border:1px solid #e5dfd4;border-radius:8px;padding:12px;text-decoration:none}
.price{font-weight:600;font-size:18px}.product{display:grid;gap:24px;grid-template-columns:minmax(0,1fr)}
@media(min-width:760px){.product{grid-template-columns:1fr 1fr}}
button{min-height:48px;padding:0 28px;border-radius:999px;border:0;background:#1f1e1c;color:#fff;font-size:16px}
label{display:block;margin:12px 0 4px}input{min-height:44px;width:80px;font-size:16px}`;

function layout({ title, meta, body, schema = "" }) {
  return `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
${meta === null ? "" : `<meta name="description" content="${esc(meta)}">`}
<link rel="icon" href="/favicon.png">
<style>${CSS}</style>
${schema}
</head><body>
<header><a class="brand" href="/">${esc(STORE_NAME)}</a><a href="/collections/all">Shop</a><a href="/collections/camp">Camp</a><a href="/cart">Cart</a></header>
<main>
${body}
</main>
<footer><a href="/pages/about">About</a><a href="/pages/shipping">Shipping</a><a href="/pages/returns">Returns</a><span>© 2026 ${esc(STORE_NAME)}, Montreal</span></footer>
</body></html>
`;
}

function productTitle(name) {
  return `${name} | ${STORE_NAME} Montreal`;
}

function productMeta(name, price) {
  return `Shop the ${name} from ${STORE_NAME}, made for Canadian outdoors. $${price} CAD, free shipping over $100 and easy 30-day returns.`;
}

/**
 * The "merchant fixed it" variant (re-verify demo): the beanie's link
 * points at the scarf that actually exists. Everything else — the
 * missing meta, the 2 MB hero, the alt text — is left as it was.
 */
let FIXED = false;

function productDescriptionHtml(handle, name, specific) {
  const link =
    handle !== "wool-beanie"
      ? ""
      : FIXED
        ? ` Pair it with our <a href="/products/wool-scarf">Herringbone Wool Scarf</a> for the full winter set.`
        : ` Pair it with our <a href="${PLANTED.brokenLinkTarget}">Merino Scarf</a> for the full winter set.`;
  return `<p>${esc(specific)}${link}</p>
<p>Like everything at ${esc(STORE_NAME)}, the ${esc(name)} is chosen to be repaired rather than replaced, and it is backed by our workshop in Montreal. If anything fails in normal use, send it back and we will fix it or swap it.</p>`;
}

function productPage(p, i) {
  const [handle, name, price, , , specific] = p;
  const isTote = `/products/${handle}` === PLANTED.noMetaPage;
  const img = isTote ? PLANTED.heroImage : `/images/${handle}.png`;
  const [w, h] = isTote ? [1200, 640] : [600, 600];
  const alt = ALT_KEPT.has(handle) ? ` alt="${esc(name)}, product photo"` : ""; // planted: no alt
  const rating = (4.5 + (i % 5) / 10).toFixed(1);
  const reviews = 12 + ((i * 7) % 60);
  const schema = `<script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org",
    "@type": "Product",
    name,
    image: img,
    brand: { "@type": "Brand", name: STORE_NAME },
    offers: { "@type": "Offer", price: price.toFixed(2), priceCurrency: "CAD", availability: "https://schema.org/InStock" },
    aggregateRating: { "@type": "AggregateRating", ratingValue: rating, reviewCount: reviews },
  })}</script>`;
  const body = `<div class="product">
<img src="${img}"${alt} width="${w}" height="${h}">
<div>
<h1>${esc(name)}</h1>
<p class="price">$${price}.00 CAD</p>
<p>Rated ${rating} out of 5 from ${reviews} customer reviews.</p>
<div class="product__description">
${productDescriptionHtml(handle, name, specific)}
</div>
<form action="/cart" method="get">
<label for="qty">Quantity</label>
<input id="qty" name="quantity" type="number" min="1" value="1">
<p><button type="submit">Add to cart</button></p>
</form>
<h2>Shipping &amp; returns</h2>
<p>Free shipping across Canada over $100. <a href="/pages/returns">30-day returns</a>.</p>
</div>
</div>${
    `/products/${handle}` === PLANTED.jsErrorPage
      ? // Planted (Tier 2): a reviews app whose loader never shipped — throws in a real browser.
        `\n<div id="reviews"></div>\n<script>window.LarchReviews.mount("#reviews");</script>`
      : ""
  }`;
  return layout({ title: productTitle(name), meta: isTote ? null : productMeta(name, price), body, schema });
}

function collectionPage([handle, label, blurb]) {
  const items = PRODUCTS.filter((p) => handle === "all" || p[3] === handle);
  const cards = items
    .map(
      ([h, name, price]) => `<a class="card" href="/products/${h}">
<img src="/images/${h}.png" alt="${esc(name)}" width="600" height="600">
<h2>${esc(name)}</h2><p class="price">$${price}.00</p></a>`,
    )
    .join("\n");
  return layout({
    title: `${label} — Outdoor Goods | ${STORE_NAME}`,
    meta: blurb,
    body: `<h1>${esc(label)}</h1>\n<p>${esc(blurb)}</p>\n${
      `/collections/${handle}` === PLANTED.overflowPage
        ? // Planted (Tier 2): a fixed-width banner — fine on desktop, wider than a phone.
          `<div class="promo" style="width:560px;padding:16px;background:#1f1e1c;color:#fff;border-radius:8px">Winter sale on camp gear — free shipping this week</div>\n`
        : ""
    }<div class="grid">\n${cards}\n</div>`,
  });
}

function homePage() {
  const featured = PRODUCTS.slice(2, 6)
    .map(
      ([h, name, price]) => `<a class="card" href="/products/${h}">
<img src="/images/${h}.png" alt="${esc(name)}" width="600" height="600">
<h2>${esc(name)}</h2><p class="price">$${price}.00</p></a>`,
    )
    .join("\n");
  return layout({
    title: `${STORE_NAME} — Outdoor Goods Made in Montreal`,
    meta: "Wool, waxed canvas and cast iron for Canadian winters and summers on the water. Made and chosen in Montreal, shipped free across Canada over $100.",
    body: `<h1>Outdoor goods built to be repaired, not replaced</h1>
<p>From our Montreal workshop: wool, waxed canvas and cast iron for every season. <a href="/collections/all">Shop everything</a> or browse <a href="/collections/camp">camp gear</a>.</p>
<h2>Featured this week</h2>
<div class="grid">
${featured}
</div>`,
  });
}

function infoPage([, title, meta, h1, text]) {
  return layout({ title, meta, body: `<h1>${esc(h1)}</h1>\n<p>${esc(text)}</p>` });
}

function cartPage() {
  return layout({
    title: `Your Cart — Free Shipping Over $100 | ${STORE_NAME}`,
    meta: "Review the items in your Larch & Co. cart. Orders over $100 ship free anywhere in Canada, and every item can be returned within 30 days of delivery.",
    body: `<h1>Your cart</h1>\n<p>Your cart is empty. <a href="/collections/all">Continue shopping</a>.</p>`,
  });
}

function notFoundPage() {
  return layout({
    title: `Page Not Found | ${STORE_NAME} Outdoor Goods`,
    meta: "The page you were looking for could not be found. Browse all Larch & Co. outdoor goods instead, shipped free across Canada on orders over $100.",
    body: `<h1>Page not found</h1>\n<p>That page doesn't exist. <a href="/collections/all">Browse all products</a>.</p>`,
  });
}

// ---------------------------------------------------------------- guards

/** Clean pages must not trip the Tier 1 checkers (keeps the demo signal-only). */
function assertClean(label, { title, meta, words }) {
  const errs = [];
  if (title.length < 30 || title.length > 60) errs.push(`title ${title.length} chars`);
  if (meta !== null && (meta.length < 120 || meta.length > 160)) errs.push(`meta ${meta.length} chars`);
  if (words !== undefined && words < 50) errs.push(`description ${words} words`);
  if (errs.length) throw new Error(`Demo store page ${label} would add unplanned findings: ${errs.join(", ")}`);
}

function validate() {
  PRODUCTS.forEach(([handle, name, price, , , specific]) => {
    const text = productDescriptionHtml(handle, name, specific).replace(/<[^>]+>/g, " ");
    assertClean(handle, {
      title: productTitle(name),
      meta: `/products/${handle}` === PLANTED.noMetaPage ? null : productMeta(name, price),
      words: text.trim().split(/\s+/).length,
    });
  });
  for (const [h, label, blurb] of COLLECTIONS) assertClean(h, { title: `${label} — Outdoor Goods | ${STORE_NAME}`, meta: blurb });
  for (const [h, title, meta] of INFO_PAGES) assertClean(h, { title, meta });
  const missingAlt = PRODUCTS.filter(([h]) => !ALT_KEPT.has(h)).length;
  if (missingAlt !== PLANTED.altMissingCount) throw new Error(`Expected ${PLANTED.altMissingCount} alt-less products, got ${missingAlt}`);
}

// ---------------------------------------------------------------- build

export function buildDemoStore(outDir, origin, { fixed = false } = {}) {
  if (!/^https?:\/\/[^/]+$/.test(origin ?? "")) throw new Error(`buildDemoStore needs an origin like https://host, got ${origin}`);
  FIXED = fixed;
  validate();
  fs.rmSync(outDir, { recursive: true, force: true });
  const write = (rel, data) => {
    const abs = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, data);
  };

  const urls = ["/"];
  write("index.html", homePage());
  PRODUCTS.forEach((p, i) => {
    write(`products/${p[0]}.html`, productPage(p, i));
    write(`images/${p[0]}.png`, productImage(p[4]));
    urls.push(`/products/${p[0]}`);
  });
  const tote = PRODUCTS.find(([h]) => `/products/${h}` === PLANTED.noMetaPage);
  write(PLANTED.heroImage.slice(1), oversizedHero(tote[4]));
  for (const c of COLLECTIONS) {
    write(`collections/${c[0]}.html`, collectionPage(c));
    urls.push(`/collections/${c[0]}`);
  }
  for (const pg of INFO_PAGES) {
    write(`pages/${pg[0]}.html`, infoPage(pg));
    urls.push(`/pages/${pg[0]}`);
  }
  write("cart.html", cartPage());
  write("404.html", notFoundPage());
  write("favicon.png", productImage([60, 90, 60], 32));

  write(
    "sitemap.xml",
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
      .map((u) => `  <url><loc>${origin}${u}</loc></url>`)
      .join("\n")}\n</urlset>\n`,
  );
  write("robots.txt", `User-agent: *\nDisallow: /admin\nDisallow: /checkouts\nSitemap: ${origin}/sitemap.xml\n`);
  return { pages: urls.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const out = process.argv[2] ?? path.join(here, "dist");
  // On Vercel: production builds use the stable production domain,
  // previews use their own deployment URL.
  const vercelHost =
    process.env.VERCEL_ENV === "production"
      ? process.env.VERCEL_PROJECT_PRODUCTION_URL
      : process.env.VERCEL_URL;
  const origin = process.argv[3] ?? (vercelHost ? `https://${vercelHost}` : "http://127.0.0.1:4321");
  // DEMO_STORE_FIXED=1 builds the "merchant published the fix" variant.
  const fixed = process.env.DEMO_STORE_FIXED === "1";
  const { pages } = buildDemoStore(out, origin, { fixed });
  if (fixed) console.log("Variant: FIXED (broken link corrected)");
  const hero = fs.statSync(path.join(out, PLANTED.heroImage.slice(1))).size;
  console.log(`Built ${STORE_NAME}: ${pages} pages for ${origin} → ${out} (hero ${(hero / 1048576).toFixed(2)} MB)`);
}
