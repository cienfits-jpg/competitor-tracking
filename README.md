# Competitor Tracker

## Vercel par deploy
1. Zip extract karo.
2. GitHub par new repo banao aur folder ke andar ki saari files upload karo.
3. vercel.com > Add New > Project > repo import karo.
4. Framework Preset: Other. Build command khali. Deploy.

CLI se: folder mein `npx vercel --prod`

## Data kahan se aata hai
- Shopify: /products.json (published_at, created_at, updated_at)
- WooCommerce: /wp-json/wp/v2/product (publish aur modified date)
- WordPress product feed: /?post_type=product&feed=rss2 (sirf publish date)
- Baqi sites: sitemap.xml (sirf lastmod, "new" nahi dikhaya jata)

## Limits
- Jo site bot block kare ya data public na rakhe, wo scan nahi hogi.
- Delete hue products nazar nahi aate.
- Shopify updated date stock ya system changes se bhi badal sakti hai; kya badla ye nahi pata chalta.
- Saved stores sirf aapke browser mein rehte hain.
- App public hai: link jiske paas ho wo use kar sakta hai.
