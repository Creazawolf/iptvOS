#!/usr/bin/env node
// The media library (hub/lib/library.mjs): versions of the same title, the Kids section, shelves and browsing.
// Part 1 uses a small catalogue of its own, part 2 a hub with the demo provider and its mock TMDB.
//   node hub/test/library.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Catalog } from '../lib/catalog.mjs';
import { setHubLanguage } from '../lib/i18n.mjs';
import { ageOf, Library } from '../lib/library.mjs';
import { Media } from '../lib/media.mjs';
import { search } from '../lib/search.mjs';
import { Store } from '../lib/store.mjs';
import { Tmdb } from '../lib/tmdb.mjs';
import { isKidsName, matchTitle, splitTitle } from '../lib/util.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let passed = 0;
let failed = 0;
const ok = (name, cond, extra = '') => {
  if (cond) passed++; else failed++;
  console.log(`${cond ? '  ✓' : '  ✗'} ${name}${extra !== '' ? '  ' + extra : ''}`);
};
const dirs = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'g3lib-')); dirs.push(d); return d; };
const watchdog = setTimeout(() => { console.log('  ✗ took too long'); process.exit(1); }, 60e3);
watchdog.unref();

console.log('\n  Titles and categories');
{
  const t = (s) => matchTitle(splitTitle(s).title);
  ok('codes in front do not matter', t('4K-SC - PAW Patrol: The Dino Movie') === 'paw patrol the dino movie' && t('D+ - Bluey (AU)') === 'bluey' && t('EN - Bluey') === 'bluey');
  ok('real titles are left alone', splitTitle('300 - Rise of an Empire').title === '300 - Rise of an Empire' && splitTitle('SPIDER-MAN - Far From Home').title === 'SPIDER-MAN - Far From Home' && splitTitle('9-1-1').title === '9-1-1');
  ok('sequels are not merged', t('Kill Bill (Vol. 2)') !== t('Kill Bill (Vol. 1)') && t('Cars 2') !== t('Cars'));
  ok('children’s categories by name', ['NETFLIX KIDS ⁴ᴷ', 'SVENSKA BARN', 'SE | Barnfilmer (svenskt tal)', 'EN | Familj', 'NICKELODEON', 'DE | Kinderfilme', 'DK | BØRN'].every(isKidsName));
  ok('other categories are not', !['DISNEY+ ADULT SWIM', 'EN - NEW RELEASE', 'Skidskytte', 'FAMILY GUY 24/7', 'NORDIC DISNEY+'].some(isKidsName));
  ok('age limit: Sweden first, then the USA', ageOf({ release_dates: { results: [{ iso_3166_1: 'US', release_dates: [{ certification: 'R' }] }, { iso_3166_1: 'SE', release_dates: [{ certification: '' }, { certification: '11' }] }] } }) === 11 &&
    ageOf({ content_ratings: { results: [{ iso_3166_1: 'US', rating: 'TV-MA' }] } }) === 17 && ageOf({}) === null);
}

console.log('\n  A small catalogue');
{
  setHubLanguage(() => 'sv');
  const dir = tmp();
  const store = new Store(dir);
  store.data.playlists.push({ id: 'p1', name: 'T', type: 'xtream', server: 'http://x.test', username: 'u', password: 'p', enabled: true, created: 1 });
  const catalog = new Catalog(store, dir);
  const cat = (pid, name) => ({ pid, name });
  const film = (sid, title, year, c, more = {}) => ({ sid: String(sid), title, year, poster: 'http://x.test/' + sid + '.jpg', rating: 7, added: sid, cat: c, ext: 'mp4', tmdb: '', ...more });
  catalog.raw.set('p1', {
    fetchedAt: Date.now(), errors: [],
    live: { cats: [cat('1', 'SE')], items: [
      { sid: '1', name: 'SE: SVT 1 HD', cat: '1' }, { sid: '2', name: 'SE: Kanal 5', cat: '1' }, { sid: '3', name: 'UK: SKY SPORTS F1', cat: '1' }, { sid: '4', name: 'SE: SVT24', cat: '1' }] },
    vod: { cats: [cat('1', 'EN - NEW'), cat('2', 'EN - KIDS'), cat('3', 'SVENSKA BARN'), cat('4', 'HIDDEN')], items: [
      film(10, 'Shrek', 2001, '1'), film(11, 'Shrek', 2001, '2'), film(12, 'Shrek (SE)', 2001, '3'), film(13, 'Shrek 2', 2004, '2'),
      film(20, 'Night Horror', 2025, '1'), film(21, 'Night Horror', 1980, '1'), film(22, 'Old Christmas', 1990, '1'), film(23, 'Bad Bunny', 2020, '2'),
      film(30, 'Julafton hos Sven', 2020, '3'), film(40, 'Secret', 2020, '4')] },
    series: { cats: [cat('1', 'DRAMA'), cat('2', 'KIDS')], items: [
      { sid: '50', title: 'Bluey', year: 2018, cat: '2', added: 99, rating: 9, genre: 'Animation / Family / Kids', poster: '', backdrop: '', plot: '' },
      { sid: '51', title: 'Crime', year: 2020, cat: '1', added: 98, rating: 8, genre: 'Crime, Drama', poster: '', backdrop: '', plot: '' }] }
  });
  catalog.rebuild();
  for (const k of ['live', 'vod', 'series']) store.curation(k).visible = [...catalog.idx[k].cats.keys()].filter((id) => id !== 'p1:v:4');
  catalog.applyCuration();
  const tmdb = new Tmdb(store, dir);
  const lib = new Library(store, catalog, tmdb, dir);
  const media = new Media(store, catalog, tmdb, null, dir);
  const names = (r) => r.items.map((x) => x.title).join(',');

  const kids = lib.browse({ section: 'kids', sort: 'name' });
  const movies = lib.browse({ section: 'movies', sort: 'name' });
  ok('Kids: films and series from the children’s categories, each title once', names(kids) === 'Bad Bunny,Bluey,Julafton hos Sven,Shrek (SE),Shrek 2', names(kids));
  ok('Movies: without the children’s titles and hidden categories', names(movies) === 'Night Horror,Night Horror,Old Christmas', names(movies));
  ok('the version in the hub’s language is shown first', kids.items.find((x) => /Shrek \(SE\)/.test(x.title)).id === 'p1:12');
  const more = await lib.more('vod', 'p1:11');
  ok('all versions are on the detail page', more.versions.map((v) => v.category).sort().join() === 'EN - KIDS,EN - NEW,SVENSKA BARN');
  ok('a category shows its own version', lib.browse({ category: 'p1:v:2', sort: 'name' }).items.find((x) => x.title === 'Shrek').id === 'p1:11');
  ok('kinds in Kids', names(lib.browse({ section: 'kids', kind: 'series' })) === 'Bluey');
  ok('genres from the provider work without TMDB', lib.workOf('series', 'p1:51').genres.has(80) && lib.workOf('series', 'p1:50').genres.has(10751));
  ok('decades', movies.decades.map((d) => d.id + ':' + d.count).join() === '2020:1,1990:1,1980:1' && names(lib.browse({ section: 'movies', decade: 1980 })) === 'Night Horror');
  ok('Christmas films by title', lib.christmas('kids').map((w) => w.e.o.title).join() === 'Julafton hos Sven' && lib.christmas('movies').length === 1);

  store.curation('vod').kids['p1:v:2'] = false;
  catalog.applyCuration();
  ok('your own choice beats the guess', !names(lib.browse({ section: 'kids', sort: 'name' })).includes('Bad Bunny') && catalog.categories('vod').find((c) => c.id === 'p1:v:2').kids === false);
  store.curation('vod').kids = {};
  catalog.applyCuration();

  lib.meta['vod|bad bunny|2020'] = { id: 5, g: [27], p: 3, v: 900, r: 7, b: '', a: 18, t: Date.now(), full: 1 };
  lib.metaGen++;
  ok('a title rated 15+ never shows under Kids', !lib.isKidsItem('vod', 'p1:23') && names(lib.browse({ section: 'movies', sort: 'name' })).startsWith('Bad Bunny'));
  lib.meta['vod|shrek|2001'] = { id: 808, g: [16, 10751], p: 80, v: 9000, r: 7.7, b: '/b.jpg', s: [2150, 'Shrek - samling', '/s.jpg', ''], a: 0, t: Date.now(), full: 1 };
  lib.meta['vod|shrek 2|2004'] = { id: 809, g: [16, 10751], p: 60, v: 9000, r: 7.3, b: '', s: [2150, 'Shrek - samling', '/s.jpg', ''], a: 0, t: Date.now(), full: 1 };
  lib.metaGen++;
  const coll = lib.collections('kids');
  ok('collections', coll.length === 1 && coll[0].name === 'Shrek' && coll[0].count === 2 && names(lib.browse({ section: 'kids', collection: 2150 })) === 'Shrek (SE),Shrek 2');
  ok('more like this: the same film series first, only children’s titles', (await lib.more('vod', 'p1:12')).items[0].title === 'Shrek 2');
  ok('backdrop from TMDB on list items', /w1280\/b\.jpg$/.test(lib.browse({ section: 'kids' }).items.find((x) => /Shrek \(SE\)/.test(x.title)).backdrop));

  await media.saveProgress({ id: 'p1:12', kind: 'vod', position: 5000, duration: 5100 });
  ok('watched to the end → Watch again', (await lib.home('kids')).shelves.find((s) => s.id === 'again').items[0].id === 'p1:12');
  const picks = new Set(Array.from({ length: 40 }, () => lib.random('kids').title));
  ok('Surprise me: never something already seen, only from the section', picks.size >= 2 && !picks.has('Shrek (SE)') && [...picks].every((t) => names(kids).includes(t)), [...picks].join(','));
  await media.saveProgress({ id: 'p1:13', kind: 'vod', position: 600, duration: 5100 });
  await media.saveProgress({ id: 'p1:13', kind: 'vod', position: 5100, duration: 5100, removed: true });
  ok('removed from Continue watching is not the same as watched', !store.watched['vod:p1:13'] && !media.continueList().length);
  store.setProgress('episode:p1:900', { id: 'p1:900', kind: 'episode', seriesId: 'p1:50', position: 60, updated: Date.now() - 5000 });
  store.setProgress('episode:p1:901', { id: 'p1:901', kind: 'episode', seriesId: 'p1:50', position: 60, updated: Date.now() });
  await media.saveProgress({ id: 'p1:901', kind: 'episode', seriesId: 'p1:50', position: 1, duration: 1, removed: true });
  ok('removing a series removes the row but keeps older positions', !media.continueList().length && media.positions()['p1:900'][0] === 60);

  const q = (s) => search(catalog, s).live.map((c) => c.name).join(',');
  ok('search: spaces do not matter', q('svt1').includes('SVT 1') && q('kanal5') === 'SE: Kanal 5' && q('skysports f1') === 'UK: SKY SPORTS F1' && q('svt 24') === 'SE: SVT24');
  ok('search: two characters do not match across words', !q('e1').includes('SVT'));
  await store.flush();
  await lib.flush();
}

console.log('\n  A hub with the demo provider');
const mocks = await import(join(ROOT, 'scripts', 'dev-mocks.mjs'));
const freePort = () => new Promise((resolve) => { const s = http.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const mockPort = await freePort();
const mock = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (mocks.handleTmdb(req, res, url)) return;
  if (url.pathname.startsWith('/__xtream/') && (await mocks.handleXtream(req, res, url))) return;
  res.writeHead(404).end();
});
await new Promise((r) => mock.listen(mockPort, r));
const hubPort = await freePort();
const hub = spawn(process.execPath, [join(ROOT, 'hub', 'server.mjs'), '--port', String(hubPort), '--img-port', '0', '--data', tmp(), '--seed-demo', `http://localhost:${mockPort}/__xtream`, '--demo-tmdb', `http://127.0.0.1:${mockPort}/__tmdb`], { stdio: ['ignore', 'pipe', 'pipe'] });
let hubLog = '';
hub.stdout.on('data', (c) => { hubLog += c; });
hub.stderr.on('data', (c) => { hubLog += c; });
const get = async (path) => { const r = await fetch(`http://localhost:${hubPort}${path}`); return { status: r.status, data: await r.json() }; };
const post = (path, body) => fetch(`http://localhost:${hubPort}${path}`, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());
const waitFor = async (fn, ms) => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    try { const v = await fn(); if (v) return v; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  return null;
};
try {
  const ready = await waitFor(async () => (await get('/api/tv/bootstrap')).data.vod.categories.length > 0, 25e3);
  ok('the hub starts', !!ready, ready ? '' : hubLog.slice(-300));
  const early = (await get('/api/library/home?section=movies')).data;
  ok('Movies has shelves before TMDB has answered', early.shelves.some((s) => s.id === 'recent') && early.count.vod > 100);
  // ~16 lookups a second at most (util.mjs), so only the beginning is awaited here. Children's titles go first.
  const kidsKnown = await waitFor(async () => {
    const h = (await get('/api/library/home?section=kids')).data;
    return h.genres.some((g) => g.id === 28 || g.id === 35) && h;
  }, 20e3);
  const st = (await get('/api/admin/status')).data.library;
  ok('titles are looked up in the background, children’s first', !!kidsKnown && st.known > 20 && st.known < st.titles, `${st.known} of ${st.titles}`);
  const boot = (await get('/api/tv/bootstrap')).data;
  ok('bootstrap: caps.library and kids on the categories', boot.caps.library === true && boot.vod.categories.some((c) => c.kids === true) && boot.vod.categories.some((c) => c.kids === false));
  for (const section of ['movies', 'series', 'kids']) {
    const h = (await get('/api/library/home?section=' + section)).data;
    ok(`${section}: shelves, genres`, h.shelves.length >= 2 && h.genres.length >= 3, h.shelves.map((s) => `${s.id}:${s.items.length}`).join(' '));
    if (section === 'kids') ok('kids: only children’s titles', h.shelves.every((s) => s.items.every((x) => boot[x.kind].categories.find((c) => c.id === x.categoryId).kids)));
  }
  const g = (await get('/api/library/browse?section=movies&genre=35&sort=rating&limit=10')).data;
  ok('browse a genre', g.total > 0 && g.items.length === Math.min(10, g.total) && g.genres.length > 3 && g.decades.length >= 1, `${g.total} films`);
  const kid = kidsKnown.shelves[0].items[0];
  ok('next page has no filter lists', !('genres' in (await get('/api/library/browse?section=movies&genre=35&sort=rating&limit=10&offset=10')).data));
  ok('more like this', (await get(`/api/library/more?kind=${kid.kind}&id=${encodeURIComponent(kid.id)}`)).data.items.length >= 4);
  ok('surprise me', !!(await get('/api/library/random?section=movies')).data.item);
  ok('unknown section → 400', (await get('/api/library/home?section=x')).status === 400);
  const c = boot.vod.categories.find((k) => !k.kids);
  await post('/api/tv/categories/kids', { kind: 'vod', id: c.id, kids: true });
  ok('move a category to Kids from the TV', (await get('/api/tv/bootstrap')).data.vod.categories.find((k) => k.id === c.id).kids === true);
  const t0 = performance.now();
  for (let i = 0; i < 5; i++) await get('/api/library/home?section=movies');
  ok('the top of a section < 60 ms', (performance.now() - t0) / 5 < 60, `${((performance.now() - t0) / 5).toFixed(1)} ms`);
} catch (e) {
  failed++;
  console.error(e, hubLog.slice(-800));
}
hub.kill('SIGTERM');
mock.close();
mock.closeAllConnections?.();
await new Promise((r) => { hub.on('exit', r); setTimeout(r, 3000); });
for (const d of dirs) rmSync(d, { recursive: true, force: true });
console.log(`\n${failed ? '✗' : '✓'} ${passed}/${passed + failed} checks passed\n`);
process.exit(failed ? 1 : 0);
