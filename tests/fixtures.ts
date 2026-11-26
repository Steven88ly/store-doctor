/**
 * Local fixture store (AGENT.md §11, eval 6): a tiny Shopify-like
 * storefront served over HTTP on an ephemeral port. Tests never
 * touch a real live merchant store. The server records every
 * request (URL + timestamp) so politeness tests can assert on
 * rate and robots.txt behaviour.
 */

import http from "node:http";

export interface RequestLogEntry {
  url: string;
  method: string;
  at: number;
}

const META_GOOD =
  "Shop the best cotton tees and hoodies in Montreal — free shipping over $75, easy returns within 30 days, always in stock.";
const META_SHORT = "Tees and hoodies.";

export const FIXTURE_ORIGIN = "http://127.0.0.1";

function productPage(opts: {
  title: string;
  meta: string | null;
  description: string;
  schema: string;
  headings: string;
  images: string;
  extra?: string;
}): string {
  return `<!DOCTYPE html><html><head>
<title>${opts.title}</title>
${opts.meta !== null ? `<meta name="description" content="${opts.meta}">` : ""}
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="/favicon.ico">
${opts.schema}
</head><body>
<header><a href="/">Home</a> <a href="/cart">Cart</a></header>
${opts.headings}
<div class="product__description">${opts.description}</div>
${opts.images}
${opts.extra ?? ""}
</body></html>`;
}

export const BLUE_HOODIE_HTML = productPage({
  title: "Blue Hoodie",
  meta: null, // no meta description — meta checker must flag it
  description: "A blue hoodie. Warm and soft. Buy it now today please.",
  schema: "", // no Product schema at all
  headings: "<h1>Blue Hoodie</h1><h1>Our best hoodie</h1>", // two h1s
  images:
    '<img src="/img/hero.jpg">', // no alt, no dimensions, 2 MB per HEAD
  extra: '<form><input type="text" name="q"></form><button></button>',
});

export const RED_TEE_HTML = productPage({
  title: "Red Cotton Tee — Soft, Everyday T-Shirt for Men and Women",
  meta: META_GOOD,
  description:
    "Our red cotton tee is cut from heavyweight 220gsm organic cotton grown in Turkey and sewn in Portugal. " +
    "The fit is relaxed through the body with a slightly dropped shoulder, and the collar is ribbed so it keeps " +
    "its shape after dozens of washes. It comes in sizes XS to XXL, it is pre-shrunk, and every order ships " +
    "free over $75 with easy 30-day returns if the fit is not right for you.",
  schema: `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Red Cotton Tee","image":"https://example.com/tee.jpg","offers":{"@type":"Offer","price":"29.00","priceCurrency":"CAD","availability":"https://schema.org/InStock"}}</script>`,
  headings: "<h1>Red Cotton Tee</h1><h2>Details</h2>",
  images:
    '<img src="/img/tee.jpg" alt="Red cotton tee on a model" width="800" height="1000">',
  extra: "<p>Customers love it — 4.9 stars from 212 reviews.</p>",
});

export const HOME_HTML = `<!DOCTYPE html><html><head>
<title>Northwind Supply — Everyday Essentials, Shipped Free Over $75</title>
<meta name="description" content="${META_GOOD}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="/favicon.ico">
</head><body>
<header><a href="/cart">Cart</a></header>
<h1>Northwind Supply</h1>
<nav>
<a href="/products/blue-hoodie">Blue Hoodie</a>
<a href="/products/red-tee">Red Cotton Tee</a>
<a href="/collections/sale">Sale</a>
<a href="/pages/shipping">Shipping</a>
<a href="/pages/returns">Returns</a>
<a href="/blogs/news">News</a>
<a href="/products/gone">Gone Product</a>
<a href="/admin/secret">Secret</a>
<a href="/admin/orders">Orders</a>
</nav>
<p>Welcome to our store. ${META_SHORT}</p>
</body></html>`;

export const COLLECTION_HTML = `<!DOCTYPE html><html><head>
<title>Sale Collection — Northwind Supply</title>
<meta name="description" content="${META_GOOD}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="/favicon.ico">
</head><body>
<h1>Sale</h1>
<a href="/products/blue-hoodie">Blue Hoodie</a>
<a href="/products/red-tee">Red Cotton Tee</a>
</body></html>`;

export const BLOG_HTML = `<!DOCTYPE html><html><head>
<title>News — Northwind Supply</title>
<meta name="description" content="${META_GOOD}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="/favicon.ico">
</head><body>
<h1>News</h1>
<p>Our latest updates from the workshop.</p>
<img src="/img/news.jpg" alt="">
</body></html>`;

export const SHIPPING_HTML = `<!DOCTYPE html><html><head>
<title>Shipping — Northwind Supply</title>
<meta name="description" content="${META_GOOD}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="/favicon.ico">
</head><body>
<h1>Shipping</h1>
<p>Free shipping over $75. Delivery in 2–5 business days.</p>
</body></html>`;

export const RETURNS_HTML = `<!DOCTYPE html><html><head>
<title>Returns — Northwind Supply</title>
<meta name="description" content="${META_GOOD}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="/favicon.ico">
</head><body>
<h1>Returns</h1>
<p>30-day returns, no questions asked.</p>
</body></html>`;

export const CART_HTML = `<!DOCTYPE html><html><head>
<title>Your Cart — Northwind Supply</title>
<meta name="description" content="${META_GOOD}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="/favicon.ico">
</head><body>
<h1>Your Cart</h1>
<p>Your cart is empty.</p>
<a href="/checkout">Checkout</a>
</body></html>`;

export function sitemapXml(origin: string): string {
  const paths = [
    "/",
    "/products/blue-hoodie",
    "/products/red-tee",
    "/collections/sale",
    "/pages/shipping",
    "/pages/returns",
    "/blogs/news",
    "/cart",
    "/admin/secret",
  ];
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths
    .map((p) => `<url><loc>${origin}${p}</loc></url>`)
    .join("")}</urlset>`;
}

export const ROBOTS_TXT = "User-agent: *\nDisallow: /admin/\n";

/**
 * Start the fixture server. Returns the base URL and a request log.
 * Call `close()` in afterAll. The server answers HEAD for images
 * with the Content-Length the tests assert on (hero.jpg = 2 MB).
 */
export async function startFixtureServer(): Promise<{
  baseUrl: string;
  log: RequestLogEntry[];
  close: () => Promise<void>;
}> {
  const log: RequestLogEntry[] = [];
  const server = http.createServer((req, res) => {
    log.push({ url: req.url ?? "/", method: req.method ?? "GET", at: Date.now() });
    const url = req.url ?? "/";
    const path = url.split("?")[0];
    const isHead = req.method === "HEAD";

    const send = (status: number, body: string, contentType = "text/html") => {
      res.writeHead(status, { "Content-Type": contentType });
      if (!isHead) res.end(body);
      else res.end();
    };

    if (path === "/robots.txt") return send(200, ROBOTS_TXT, "text/plain");
    if (path === "/sitemap.xml") return send(200, sitemapXml(`http://${req.headers.host}`), "application/xml");
    if (path === "/img/hero.jpg") {
      res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": "2097152" });
      return isHead ? res.end() : res.end(Buffer.alloc(1024));
    }
    if (path === "/img/tee.jpg") {
      res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": "45000" });
      return isHead ? res.end() : res.end(Buffer.alloc(1024));
    }
    if (path === "/img/news.jpg") {
      res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": "30000" });
      return isHead ? res.end() : res.end(Buffer.alloc(1024));
    }
    if (path === "/products/gone") return send(404, "Not found");
    if (path === "/admin/secret") return send(200, "<html><body><h1>Secret</h1></body></html>");

    const pages: Record<string, string> = {
      "/": HOME_HTML,
      "/products/blue-hoodie": BLUE_HOODIE_HTML,
      "/products/red-tee": RED_TEE_HTML,
      "/collections/sale": COLLECTION_HTML,
      "/pages/shipping": SHIPPING_HTML,
      "/pages/returns": RETURNS_HTML,
      "/blogs/news": BLOG_HTML,
      "/cart": CART_HTML,
    };
    if (pages[path]) return send(200, pages[path]);
    return send(404, "Not found");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    log,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** A second, minimal server with no sitemap — for the discovery fallback test. */
export async function startNoSitemapServer(): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const server = http.createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    if (path === "/sitemap.xml") {
      res.writeHead(404);
      return res.end();
    }
    if (path === "/robots.txt") {
      res.writeHead(404);
      return res.end();
    }
    if (path === "/products/red-tee") {
      res.writeHead(200, { "Content-Type": "text/html" });
      return res.end(RED_TEE_HTML);
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(HOME_HTML);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
