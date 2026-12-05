const DAY = 86400000;
const BUDGET = 40000;

const json = r => { if (!r || r.status !== 200) return null; try { return JSON.parse(r.body); } catch { return null; } };
const iso = d => { const t = Date.parse(d); return Number.isNaN(t) ? null : new Date(t).toISOString(); };
const decode = s => String(s || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&#(x?)([0-9a-f]+);/gi, (m, x, n) => { const c = parseInt(n, x ? 16 : 10); return c <= 0x10ffff ? String.fromCodePoint(c) : m; })
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();

export function normalizeUrl(input) {
  let s = String(input || '').trim();
  if (!s) throw new Error('Store ka URL daalo');
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  const u = new URL(s);
  if (!u.hostname.includes('.')) throw new Error('URL sahi nahi hai');
  return u.origin;
}

async function safe(get, url) { try { return await get(url); } catch { return null; } }

async function shopify(origin, get, start) {
  const items = new Map(); let complete = false; let warning = null;
  for (let page = 1; page <= 40; page++) {
    const data = json(await safe(get, `${origin}/products.json?limit=250&page=${page}`));
    if (!data || !Array.isArray(data.products)) {
      if (page === 1) return null;
      warning = 'Kuch pages load nahi hue, list adhoori ho sakti hai.'; break;
    }
    for (const p of data.products) {
      const v = p.variants || [];
      const prices = v.map(x => parseFloat(x.price)).filter(Number.isFinite);
      items.set(p.id, {
        name: p.title, url: `${origin}/products/${p.handle}`,
        image: p.images?.[0]?.src || null,
        price: prices.length ? Math.min(...prices) : null,
        type: p.product_type || '', tags: [].concat(p.tags || []).join(', '),
        available: v.length ? v.some(x => x.available) : null,
        created: iso(p.created_at), added: iso(p.published_at || p.created_at), updated: iso(p.updated_at)
      });
    }
    if (data.products.length < 250) { complete = true; break; }
    if (Date.now() - start > BUDGET) break;
  }
  if (!complete && !warning) warning = 'Store bohat bara hai, saare products scan nahi hue. List adhoori ho sakti hai.';
  const meta = json(await safe(get, `${origin}/meta.json`));
  return { platform: 'Shopify', source: '/products.json', dateType: 'published', currency: meta?.currency || '', items: [...items.values()], warning };
}

// WordPress REST: date_gmt = publish date, modified_gmt = last update
async function woo(origin, get, start, now) {
  const items = new Map(); let warning = null;
  const cutoff = now - 31 * DAY;
  for (const orderby of ['date', 'modified']) {
    for (let page = 1; page <= 20; page++) {
      const r = await safe(get, `${origin}/wp-json/wp/v2/product?per_page=100&page=${page}&orderby=${orderby}&order=desc&_embed=wp:featuredmedia`);
      const data = json(r);
      if (!Array.isArray(data)) {
        if (orderby === 'date' && page === 1) return null;
        warning = 'Kuch pages load nahi hue, list adhoori ho sakti hai.'; break;
      }
      for (const p of data) {
        const added = iso(p.date_gmt + 'Z');
        items.set(p.id, {
          name: decode(p.title?.rendered), url: p.link,
          image: p._embedded?.['wp:featuredmedia']?.[0]?.source_url || null,
          price: null, type: '', tags: (p.class_list ? Object.values(p.class_list) : []).filter(c => /^product_(cat|tag)-/.test(c)).join(', '),
          available: null, created: added, added, updated: iso(p.modified_gmt + 'Z')
        });
      }
      const total = Number(r.headers?.['x-wp-totalpages'] || 0);
      const last = data.at(-1);
      if (data.length < 100 || (total && page >= total)) break;
      if (Date.parse(last[orderby + '_gmt'] + 'Z') < cutoff) break;
      if (page === 20 || Date.now() - start > BUDGET) { warning = 'Scan limit aa gayi, list adhoori ho sakti hai.'; break; }
    }
  }
  return { platform: 'WooCommerce', source: '/wp-json/wp/v2/product', dateType: 'published', currency: '', items: [...items.values()], warning };
}

// WordPress product RSS feed: pubDate = asli publish date (update date nahi hoti)
async function feed(origin, get, start, now) {
  const items = new Map(); let warning = null;
  for (let page = 1; page <= 30; page++) {
    const r = await safe(get, `${origin}/?post_type=product&feed=rss2&paged=${page}`);
    if (!r || r.status !== 200 || !/<rss[\s>]/i.test(r.body)) {
      if (page > 1 && r?.status !== 404) warning = 'Feed ke kuch pages load nahi hue, list adhoori ho sakti hai.';
      break;
    }
    let oldest = Infinity, fresh = 0;
    for (const m of r.body.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
      const tag = t => { const x = m[1].match(new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`, 'i')); return x ? decode(x[1]) : null; };
      const url = tag('link'), added = iso(tag('pubDate'));
      if (!url || !added || items.has(url)) continue;
      if (!/post_type=product/.test(tag('guid') || '') && !/\/product\//.test(url)) continue; // blog posts nahi
      fresh++; oldest = Math.min(oldest, Date.parse(added));
      items.set(url, { name: tag('title'), url, image: null, price: null, type: '', tags: '', available: null, created: added, added, updated: null });
    }
    if (!fresh || oldest < now - 31 * DAY) break;
    if (page === 30 || Date.now() - start > BUDGET) { warning = 'Scan limit aa gayi, list adhoori ho sakti hai.'; break; }
  }
  if (!items.size) return null;
  return { platform: 'WordPress (product feed)', source: 'RSS product feed', dateType: 'feed', currency: '', items: [...items.values()], warning };
}

// Fallback: sitemap sirf "lastmod" deta hai, is liye ise NEW product nahi kaha jata
async function sitemap(origin, get, start) {
  const robots = await safe(get, `${origin}/robots.txt`);
  const queue = robots?.status === 200 ? [...robots.body.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map(m => m[1]) : [];
  queue.push(...['sitemap.xml', 'sitemap_index.xml', 'product-sitemap.xml', 'wp-sitemap.xml'].map(f => `${origin}/${f}`));
  const seen = new Set(); const items = new Map(); let warning = null;
  while (queue.length) {
    if (seen.size >= 30 || Date.now() - start > BUDGET) { warning = 'Sitemap bohat bara hai, list adhoori ho sakti hai.'; break; }
    const url = queue.shift();
    if (seen.has(url)) continue;
    seen.add(url);
    const r = await safe(get, url);
    if (!r || r.status !== 200) continue;
    if (/<sitemapindex/i.test(r.body)) {
      const subs = [...r.body.matchAll(/<loc>([\s\S]*?)<\/loc>/gi)].map(m => decode(m[1]));
      const prod = subs.filter(s => /product/i.test(s));
      queue.push(...(prod.length ? prod : subs));
      continue;
    }
    const productMap = /product/i.test(new URL(url).pathname);
    for (const m of r.body.matchAll(/<url>([\s\S]*?)<\/url>/gi)) {
      const block = m[1];
      const tag = t => { const x = block.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`, 'i')); return x ? decode(x[1]) : null; };
      const loc = tag('loc');
      if (!loc || !/^https?:\/\//i.test(loc)) continue;
      const path = new URL(loc).pathname;
      if (!(/\/(products?|p|item)\/[^/]+/i.test(path) || (productMap && path.length > 1 && !/^\/shop\/?$/.test(path)))) continue;
      const slug = path.split('/').filter(Boolean).pop() || '';
      let name = tag('image:title');
      if (!name) { try { name = decodeURIComponent(slug); } catch { name = slug; } name = name.replace(/\.html?$/, '').replace(/[-_]+/g, ' '); }
      items.set(loc, { name, url: loc, image: tag('image:loc'), price: null, type: '', tags: '', available: null, created: null, added: null, updated: iso(tag('lastmod')) });
    }
  }
  if (!items.size) return null;
  return { platform: 'Other (sitemap)', source: 'sitemap.xml', dateType: 'lastmod', currency: '', items: [...items.values()], warning };
}

export async function scan(input, get, now = Date.now()) {
  const origin = normalizeUrl(input);
  const start = Date.now();
  const log = [];
  const traced = async url => {
    const path = url.replace(origin, '');
    try {
      let r = await get(url);
      if ([502, 504].includes(r.status) && Date.now() - start < 20000) { await new Promise(f => setTimeout(f, 1500)); r = await get(url); } // aik dafa retry
      log.push(`${path} → ${r.status}`); return r;
    }
    catch (e) { log.push(`${path} → ${e.message}`); throw e; }
  };
  const result = await shopify(origin, traced, start) || await woo(origin, traced, start, now)
    || await feed(origin, traced, start, now) || await sitemap(origin, traced, start);
  if (!result) {
    const blocked = log.some(l => /→ (401|403|429|503)$/.test(l));
    const down = log.some(l => /→ 5(00|02|04|2\d)$/.test(l));
    const reason = down ? 'Site ke server ne error diya (5xx). Site down ho sakti hai ya automated requests rok rahi hai. Thori der baad dobara try karo.' : blocked ? 'Site ne request refuse ki (bot protection ya access band).' : 'Product data wale public links nahi mile ya samajh nahi aaye.';
    throw Object.assign(new Error('Is site se product data nahi mila. ' + reason), { log: log.slice(0, 20) });
  }
  const within = (d, days) => d && now - Date.parse(d) >= 0 && now - Date.parse(d) <= days * DAY;
  const items = result.items.filter(p => within(p.added, 30) || within(p.updated, 30));
  items.sort((a, b) => Date.parse(b.added || b.updated) - Date.parse(a.added || a.updated));
  const latest = [...result.items].filter(p => p.updated).sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated))[0] || null;
  return { ...result, store: origin, scannedAt: new Date(now).toISOString(), total: result.items.length, items, latest };
}
