// Builds data.json: every likely restroom stop in Ryan's Southern California territory
// (Santa Barbara, Ventura and Los Angeles counties), pulled from OpenStreetMap.
// Run by .github/workflows/data.yml once a week. No dependencies, Node 20+.
const fs = require('fs');

// Reuse the app's own brand list and classification so the two never drift apart.
const html = fs.readFileSync('index.html', 'utf8');
const core = html.match(/\/\/<core>([\s\S]*?)\/\/<\/core>/)[1];
const { BRANDS, classify } = new Function(core + ';return {BRANDS,classify};')();

// South edge sits at the bottom of LA County (Long Beach, San Pedro). Most of Orange County is left out on purpose.
// East edge sits just past the 605 freeway. Ryan does not work east of it.
const BBOX = { s: 33.70, w: -120.65, n: 35.12, e: -117.95 };
const ROWS = 2, COLS = 4;
const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];
const KEEP = ['amenity', 'shop', 'name', 'brand', 'operator', 'access', 'toilets', 'toilets:access', 'locked', 'fee', 'charge',
  'opening_hours', 'wheelchair', 'toilets:wheelchair', 'changing_table', 'level', 'description', 'addr:housenumber', 'addr:street'];

function query(b) {
  const box = `(${b.s},${b.w},${b.n},${b.e});`;
  const rx = BRANDS.map(x => x[0]).join('|');
  return '[out:json][timeout:170];(' +
    'nwr["amenity"="toilets"]' + box +
    'nwr["toilets"="yes"]' + box +
    'nwr["toilets:access"]' + box +
    'nwr["amenity"~"^(library|fuel)$"]' + box +
    'nwr["shop"="mall"]' + box +
    'nwr["brand"~"^(' + rx + ')$",i]' + box +
    'nwr[!"brand"]["name"~"^(' + rx + ')$",i][~"^(shop|amenity)$"~"."]' + box +
    ');out center tags qt;';
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function fetchTile(b, label) {
  const body = 'data=' + encodeURIComponent(query(b));
  for (let attempt = 0; attempt < 45; attempt++) {
    const url = ENDPOINTS[attempt % ENDPOINTS.length];
    try {
      const r = await fetch(url, {
        method: 'POST', body, signal: AbortSignal.timeout(200000),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'bathroom-break personal app (github.com/ryanhigman/bathroom-break)' },
      });
      const text = await r.text();
      const j = JSON.parse(text); // throws on the servers' HTML error pages
      if (!Array.isArray(j.elements)) throw new Error('no elements');
      if (j.remark) throw new Error('server remark: ' + j.remark);
      console.log(`${label}: ${j.elements.length} elements from ${new URL(url).host}`);
      return j.elements;
    } catch (e) {
      console.log(`${label}: attempt ${attempt + 1} at ${new URL(url).host} failed (${String(e.message).slice(0, 80)})`);
      await sleep(Math.min(60000, 10000 * (attempt + 1))); // the public servers are often full, so be patient
    }
  }
  throw new Error(label + ': every attempt failed');
}

(async () => {
  const seen = new Set(), places = [];
  const dLat = (BBOX.n - BBOX.s) / ROWS, dLon = (BBOX.e - BBOX.w) / COLS;
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    const b = { s: +(BBOX.s + r * dLat).toFixed(4), n: +(BBOX.s + (r + 1) * dLat).toFixed(4), w: +(BBOX.w + c * dLon).toFixed(4), e: +(BBOX.w + (c + 1) * dLon).toFixed(4) };
    const els = await fetchTile(b, `tile ${r * COLS + c + 1}/${ROWS * COLS}`);
    for (const el of els) {
      const key = el.type[0] + el.id;
      if (seen.has(key) || !classify(el)) continue;
      seen.add(key);
      const lat = el.lat != null ? el.lat : el.center.lat, lon = el.lon != null ? el.lon : el.center.lon;
      const tags = {};
      for (const k of KEEP) if (el.tags && el.tags[k] != null) tags[k] = el.tags[k];
      places.push([el.type[0], el.id, +lat.toFixed(5), +lon.toFixed(5), tags]);
    }
    await sleep(5000);
  }
  if (places.length < 2000) throw new Error('Only ' + places.length + ' places. That is too few to be right, keeping the old file.');
  places.sort((a, b) => a[2] - b[2] || a[3] - b[3]);
  const out = { generated: new Date().toISOString(), bbox: BBOX, count: places.length, places };
  fs.writeFileSync('data.json', JSON.stringify(out));
  console.log('Wrote data.json with ' + places.length + ' places, ' + Math.round(fs.statSync('data.json').size / 1024) + ' KB');
})().catch(e => { console.error(e.message); process.exit(1); });
