import { fetchText } from './_lib/fetcher.js';
import { scan } from './_lib/scan.js';

export default async function handler(req, res) {
  try {
    const data = await scan(req.query.url, u => fetchText(u));
    res.setHeader('Cache-Control', 's-maxage=300');
    res.status(200).json(data);
  } catch (e) {
    res.status(400).json({ error: e.message, log: e.log });
  }
}
