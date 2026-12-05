import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import zlib from 'node:zlib';

const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) blocked.addSubnet(a, p, 'ipv4');

// Sirf public internet addresses (private/internal network block)
export function isPublicIp(ip) {
  if (net.isIPv4(ip)) return !blocked.check(ip, 'ipv4');
  return /^[23]/.test(ip); // global unicast IPv6
}

function safeLookup(host, opts, cb) {
  dns.lookup(host, { all: true }, (err, list) => {
    if (err) return cb(err);
    const ok = list.filter(x => isPublicIp(x.address));
    if (!ok.length) return cb(new Error('Blocked address'));
    ok.sort((a, b) => a.family - b.family);
    if (opts.all) return cb(null, ok);
    cb(null, ok[0].address, ok[0].family);
  });
}

const MAX = 15 * 1024 * 1024;

export function fetchText(url, redirects = 4, timeout = 12000) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (!['http:', 'https:'].includes(u.protocol) || u.port) return reject(new Error('Invalid URL'));
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && !isPublicIp(host)) return reject(new Error('Blocked address'));
    const lib = u.protocol === 'https:' ? https : http;
    let timer;
    const done = (fn, v) => { clearTimeout(timer); fn(v); };
    const req = lib.get(u, {
      lookup: safeLookup,
      headers: {
        'user-agent': 'Mozilla/5.0 (compatible; CompetitorTracker/1.0)',
        accept: 'application/json,application/xml,text/xml,text/html;q=0.9,*/*;q=0.8',
        'accept-encoding': 'gzip, br'
      }
    }, res => {
      const s = res.statusCode;
      if (s >= 300 && s < 400 && res.headers.location) {
        res.resume();
        if (!redirects) return done(reject, new Error('Too many redirects'));
        clearTimeout(timer);
        return fetchText(new URL(res.headers.location, u).href, redirects - 1, timeout).then(resolve, reject);
      }
      const chunks = []; let size = 0;
      res.on('data', c => { size += c.length; if (size > MAX) req.destroy(new Error('Response too large')); else chunks.push(c); });
      res.on('error', e => done(reject, e));
      res.on('end', () => {
        try {
          let b = Buffer.concat(chunks);
          const o = { maxOutputLength: MAX * 3 };
          if (res.headers['content-encoding'] === 'br') b = zlib.brotliDecompressSync(b, o);
          else if (res.headers['content-encoding'] === 'gzip') b = zlib.gunzipSync(b, o);
          if (b[0] === 0x1f && b[1] === 0x8b) b = zlib.gunzipSync(b, o); // .xml.gz
          done(resolve, { status: s, body: b.toString('utf8'), headers: res.headers, url: u.href });
        } catch (e) { done(reject, e); }
      });
    });
    timer = setTimeout(() => req.destroy(new Error('Timeout')), timeout);
    req.on('error', e => done(reject, e));
  });
}
