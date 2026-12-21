// The media library: films and series as you want to browse them, on top of the provider's categories.
//
//   - The same title in several categories becomes one "work" with several versions.
//   - Three sections: movies and series (without the children's titles) and kids (both, only children's
//     categories – see Catalog.isKids).
//   - Shelves for finding something to watch: popular, recently added, highly rated, Christmas, watch again,
//     more like what you just watched – and genres, years and collections to browse by.
//
// Year, rating and date come from the provider's list and are enough for a basic library. With a TMDB key the
// titles also get genre, popularity, age rating and collection, looked up in the background at a calm pace and
// kept in library.json. Only TMDB is asked here, never the provider.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hubLang } from './i18n.mjs';
import { log, matchTitle, norm, warn, writeAtomic } from './util.mjs';

const DAY = 86400e3;
const META_TTL = 120 * DAY;
const MISS_TTL = 21 * DAY;
const LIST_TTL = DAY;
const SHELF = 40;            // titles on a shelf
const STEP_MS = 120;         // pause between lookups in the background
const REBUILD_MS = 60e3;     // how often new lookups are worked into the library while they are coming in
const KIDS_MAX_AGE = 14;     // titles rated 15+ never show under Kids, whatever category they are in
const FAMILY = 10751;
const KIDS_GENRE = 10762;
const CHRISTMAS = 207317;    // TMDB's keyword "christmas"
const XMAS_TITLE = /(^| )(christmas|xmas|jul|julen|jule\w*|julafton|julkalender|tomte\w*|tomten|santa|grinch|nutcracker|weihnacht\w*|noel|navidad)( |$)/;

export const SECTIONS = ['movies', 'series', 'kids'];
export const SORTS = ['popular', 'added', 'year', 'rating', 'name'];

// Genre names in the provider's series list → TMDB's ids (films have no genre until TMDB has answered).
const GENRE_WORDS = [
  [28, 'action'], [10759, 'action adventure'], [12, 'adventure aventyr'], [16, 'animation animerat anime'], [35, 'comedy komedi'],
  [80, 'crime kriminal krim brott'], [99, 'documentary dokumentar'], [18, 'drama'], [10751, 'family familj'], [14, 'fantasy'],
  [36, 'history historia'], [27, 'horror skrack rysare'], [10402, 'music musik'], [9648, 'mystery mystik'], [10749, 'romance romantik'],
  [878, 'science fiction sci fi scifi'], [53, 'thriller'], [10752, 'war krig'], [37, 'western vastern'], [10762, 'kids barn'],
  [10764, 'reality'], [10765, 'sci fi fantasy'], [10768, 'war politics'], [10766, 'soap sapa'], [10767, 'talk']
];
const GENRE_BY_NAME = new Map();
for (const [id, words] of GENRE_WORDS) {
  GENRE_BY_NAME.set(words, id);
  for (const w of words.split(' ')) if (!GENRE_BY_NAME.has(w) && w.length > 3) GENRE_BY_NAME.set(w, id);
}
GENRE_BY_NAME.set('sci fi', 878);
GENRE_BY_NAME.set('science fiction', 878);
GENRE_BY_NAME.set('war', 10752);

function genresFrom(text) {
  const out = [];
  for (const part of String(text || '').split(/\s*[,/|]\s*/)) {
    const id = GENRE_BY_NAME.get(norm(part));
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

// TV has combined genres; when browsing they count as both, so that "Action" also finds "Action & Adventure".
const GENRE_ALIAS = { 10759: [28, 12], 10765: [878, 14], 10768: [10752], 10762: [FAMILY] };
export const expandGenres = (ids) => {
  const out = new Set();
  for (const g of ids || []) for (const x of GENRE_ALIAS[g] || [g]) out.add(x);
  return out;
};

const AGE = {
  SE: { BTL: 0, 7: 7, 11: 11, 15: 15 },
  US: { G: 0, PG: 7, 'PG-13': 12, R: 16, 'NC-17': 18, 'TV-Y': 0, 'TV-Y7': 7, 'TV-G': 0, 'TV-PG': 10, 'TV-14': 14, 'TV-MA': 17 },
  GB: { U: 0, PG: 7, 12: 12, '12A': 12, 15: 15, 18: 18 },
  DE: { 0: 0, 6: 6, 12: 12, 16: 16, 18: 18 }
};

// Age limit from TMDB's release_dates (films) or content_ratings (series). null = unknown.
export function ageOf(d) {
  const by = {};
  for (const r of (d.release_dates && d.release_dates.results) || []) {
    const c = (r.release_dates || []).map((x) => x.certification).find(Boolean);
    if (c) by[r.iso_3166_1] = c;
  }
  for (const r of (d.content_ratings && d.content_ratings.results) || []) if (r.rating) by[r.iso_3166_1] = r.rating;
  for (const c of ['SE', 'US', 'GB', 'DE']) {
    const a = by[c] != null ? AGE[c][String(by[c]).toUpperCase()] : null;
    if (a != null) return a;
  }
  return null;
}

const yearOf = (x) => Number(String((x && (x.release_date || x.first_air_date)) || '').slice(0, 4)) || null;

// What is kept per title (short keys: there are tens of thousands of them).
function metaFrom(x) {
  const m = {
    id: x.id,
    g: x.genre_ids || (x.genres || []).map((g) => g.id),
    p: Math.round((x.popularity || 0) * 10) / 10,
    v: x.vote_count || 0,
    r: x.vote_average ? Math.round(x.vote_average * 10) / 10 : null,
    b: x.backdrop_path || '',
    t: Date.now()
  };
  if (x.belongs_to_collection) m.s = [x.belongs_to_collection.id, x.belongs_to_collection.name, x.belongs_to_collection.poster_path || '', x.belongs_to_collection.backdrop_path || ''];
  const age = ageOf(x);
  if (age != null) m.a = age;
  return m;
}

// The same order all day, a new one tomorrow.
function dailyShuffle(list, salt) {
  let s = Math.floor(Date.now() / DAY) * 2654435761 + salt;
  const rand = () => {
    s = (s ^ (s << 13)) | 0;
    s = (s ^ (s >>> 17)) | 0;
    s = (s ^ (s << 5)) | 0;
    return (s >>> 0) / 4294967296;
  };
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const isChristmas = (d = new Date()) => (d.getMonth() === 10 && d.getDate() >= 24) || d.getMonth() === 11 || (d.getMonth() === 0 && d.getDate() <= 6);

export class Library {
  constructor(store, catalog, tmdb, dataDir) {
    this.store = store;
    this.catalog = catalog;
    this.tmdb = tmdb;
    this.file = join(dataDir, 'library.json');
    this.meta = {};    // 'vod|title|year' -> see metaFrom, or { x: 1, t } when TMDB does not know it
    this.lists = {};   // TMDB's lists: name -> { at, items: [{ m, t, o, y }] }
    this.recs = new Map(); // 'vod:<tmdb id>' -> { at, items }
    if (existsSync(this.file)) {
      try {
        const d = JSON.parse(readFileSync(this.file, 'utf8'));
        this.meta = d.meta || {};
        this.lists = d.lists || {};
      } catch (e) {
        warn('could not read library.json – starting over', e.message);
      }
    }
    this.built = null;
    this.metaGen = 0;
    this.running = false;
    this.stopped = false;
    this.pausedUntil = 0;
    this.step = tmdb.base ? 0 : STEP_MS;
  }

  // --- Works -------------------------------------------------------------------------------

  // Only recalculated when the catalogue, the selection or the looked-up details have changed.
  get() {
    const key = this.catalog.mediaGen + '|' + this.metaGen + '|' + hubLang();
    if (this.built && this.built.key === key) return this.built;
    const t0 = Date.now();
    const works = [];
    const byId = new Map();    // 'vod:<tmdb id>' -> work
    const byTitle = new Map(); // 'vod|title|year' -> work
    const byEntry = new Map(); // 'vod:<entry id>' -> work
    const byCat = new Map();   // category id -> [work, entry]
    const kidsCats = new Set();
    for (const kind of ['vod', 'series']) {
      const k = this.catalog.idx[kind];
      for (const catId of k.order) {
        if (!k.visible.has(catId)) continue;
        const kids = this.catalog.isKids(kind, catId);
        if (kids) kidsCats.add(catId);
        const inCat = [];
        const seen = new Set();
        byCat.set(catId, inCat);
        for (const e of k.byCat.get(catId) || []) {
          if (e.mt == null) e.mt = matchTitle(e.o.title);
          const tkey = kind + '|' + e.mt + '|' + (e.o.year || '');
          const meta = this.meta[tkey];
          const tid = (meta && meta.id) || (e.tmdb && /^\d+$/.test(e.tmdb) ? Number(e.tmdb) : 0);
          let w = (tid && byId.get(kind + ':' + tid)) || byTitle.get(tkey) || null;
          if (w && tid && w.tid && w.tid !== tid) w = null; // two different films with the same name and year
          if (!w) {
            w = { kind, tkey, tid, e, copies: [], kids: false, added: 0, year: e.o.year, meta: null, n: e.mt };
            works.push(w);
          }
          w.copies.push(e);
          if (kids) w.kids = true;
          if ((e.o.added || 0) > w.added) w.added = e.o.added;
          if (!w.meta && meta && !meta.x) w.meta = meta;
          if (tid) {
            if (!w.tid) w.tid = tid;
            if (!byId.has(kind + ':' + tid)) byId.set(kind + ':' + tid, w);
          }
          if (!byTitle.has(tkey)) byTitle.set(tkey, w);
          byEntry.set(kind + ':' + e.o.id, w);
          if (!seen.has(w)) { seen.add(w); inCat.push([w, e]); }
        }
      }
    }
    for (const w of works) this.finish(w, kidsCats);
    this.built = { key, works, byId, byTitle, byEntry, byCat, kidsCats, cache: new Map() };
    const ms = Date.now() - t0;
    if (ms > 150) log(`library built in ${ms} ms (${works.length} titles)`);
    return this.built;
  }

  finish(w, kidsCats) {
    const m = w.meta;
    if (w.kids && m && m.a > KIDS_MAX_AGE) w.kids = false;
    // The version that is shown: your category order decides. For children the hub's own language goes first
    // (the version most likely to be dubbed).
    if (w.kids && w.copies.length > 1) {
      const local = w.copies.find((e) => kidsCats.has(e.o.categoryId) && this.catalog.isLocalCategory(w.kind, e.o.categoryId));
      const kid = local || w.copies.find((e) => kidsCats.has(e.o.categoryId));
      if (kid) w.e = kid;
    }
    // (10.0 and the like from the provider is usually a single vote: not counted.)
    const provider = w.copies.map((e) => e.o.rating).find((r) => r != null && r < 9.4) || null;
    // A rating from few votes counts less: pulled towards an ordinary film.
    const r = m && m.r ? m.r : provider;
    const v = m && m.r ? m.v : provider ? 40 : 0;
    w.score = r ? (r * v + 6.2 * 200) / (v + 200) : 0;
    w.pop = m ? m.p : 0;
    let g = m && m.g && m.g.length ? m.g : null;
    if (!g) {
      const own = w.copies.find((e) => e.genre);
      g = own ? genresFrom(own.genre) : [];
    }
    w.genres = expandGenres(g);
    w.coll = m && m.s ? m.s[0] : 0;
  }

  inSection(w, section) {
    if (section === 'kids') return w.kids;
    return !w.kids && w.kind === (section === 'series' ? 'series' : 'vod');
  }

  // The public object for a list. e: a particular version (when browsing its category).
  item(w, e = w.e) {
    const o = { ...e.o, kind: w.kind };
    if (w.copies.length > 1) o.versions = w.copies.length;
    if (!o.backdrop && w.meta && w.meta.b) o.backdrop = 'https://image.tmdb.org/t/p/w1280' + w.meta.b;
    if (!o.poster) {
      const other = w.copies.find((x) => x.o.poster);
      if (other) o.poster = other.o.poster;
    }
    if (w.meta && w.meta.r && w.meta.v >= 20) o.rating = w.meta.r;
    return o;
  }

  // Is the film/series part of the Kids section? (Also for favourites and Continue watching in hidden categories.)
  isKidsItem(kind, id) {
    const w = this.get().byEntry.get(kind + ':' + id);
    if (w) return w.kids;
    const e = this.catalog.entry(kind, id);
    return !!e && this.catalog.isKids(kind, e.o.categoryId);
  }

  workOf(kind, id) {
    return this.get().byEntry.get(kind + ':' + id) || null;
  }

  // --- Lists -----------------------------------------------------------------------------------

  section(section) {
    const b = this.get();
    const key = 'section|' + section;
    if (!b.cache.has(key)) b.cache.set(key, b.works.filter((w) => this.inSection(w, section)));
    return b.cache.get(key);
  }

  // The works on one of TMDB's lists that you have, in the list's order.
  matched(name) {
    const b = this.get();
    const list = this.lists[name];
    if (!list) return [];
    const kind = name.endsWith('.series') ? 'series' : 'vod';
    const out = new Set();
    for (const x of list.items) {
      let w = b.byId.get(kind + ':' + x.m.id);
      for (const t of w ? [] : [x.t, x.o]) {
        for (const y of [x.y, x.y - 1, x.y + 1]) {
          const hit = b.byTitle.get(kind + '|' + t + '|' + y);
          // A known id that differs: another film with the same name.
          if (hit && (!hit.tid || hit.tid === x.m.id)) { w = hit; break; }
        }
        if (w) break;
      }
      if (w) {
        if (!w.meta) { w.meta = x.m; this.finish(w, b.kidsCats); }
        out.add(w);
      }
    }
    return [...out];
  }

  popular(section) {
    const kinds = section === 'kids' ? ['vod', 'series'] : [section === 'series' ? 'series' : 'vod'];
    const lists = kinds.map((kind) => {
      const top = this.matched((section === 'kids' ? 'kids.' : 'trend.') + kind).filter((w) => this.inSection(w, section));
      const seen = new Set(top);
      const rest = this.section(section).filter((w) => w.kind === kind && w.pop > 0 && !seen.has(w)).sort((a, b) => b.pop - a.pop);
      return top.concat(rest);
    });
    if (lists.length === 1) return lists[0];
    const out = [];
    for (let i = 0; i < Math.max(lists[0].length, lists[1].length); i++) for (const l of lists) if (l[i]) out.push(l[i]);
    return out;
  }

  recent(section) {
    return this.section(section).slice().sort((a, b) => b.added - a.added).slice(0, 400);
  }

  top(section) {
    // Known titles only: with TMDB many votes, otherwise a good but not perfect rating from the provider (10.0 from
    // one vote is common in these lists).
    const known = this.section(section).filter((w) => (w.meta && w.meta.r ? w.meta.v >= 300 && w.meta.r >= 7.2 : w.e.o.rating >= 7.4 && w.e.o.rating < 9.4 && w.year));
    const withVotes = known.filter((w) => w.meta && w.meta.r);
    return (withVotes.length >= SHELF ? withVotes : known).sort((a, b) => b.score - a.score);
  }

  christmas(section) {
    const kinds = section === 'series' ? [] : ['xmas.vod'];
    const listed = kinds.flatMap((n) => this.matched(n)).filter((w) => this.inSection(w, section));
    const seen = new Set(listed);
    const byName = this.section(section).filter((w) => !seen.has(w) && XMAS_TITLE.test(w.n)).sort((a, b) => b.pop - a.pop || b.score - a.score);
    return listed.concat(byName);
  }

  watchedKeys() {
    return Object.entries(this.store.watched).sort((a, b) => b[1][0] - a[1][0]).map(([k]) => k);
  }

  again(section) {
    const b = this.get();
    const out = new Set();
    for (const k of this.watchedKeys()) {
      const w = b.byEntry.get(k);
      if (w && this.inSection(w, section)) out.add(w);
    }
    return [...out];
  }

  // What was last watched in the section (in progress or finished).
  lastWatched(section) {
    const b = this.get();
    const hist = Object.values(this.store.progress).filter((p) => !p.next)
      .map((p) => [p.updated, p.kind === 'episode' ? 'series:' + p.seriesId : 'vod:' + p.id])
      .concat(Object.entries(this.store.watched).map(([k, v]) => [v[0], k]))
      .sort((x, y) => y[0] - x[0]);
    for (const [, k] of hist) {
      const w = b.byEntry.get(k);
      if (w && this.inSection(w, section)) return w;
    }
    return null;
  }

  collections(section) {
    const b = this.get();
    const key = 'coll|' + section;
    if (b.cache.has(key)) return b.cache.get(key);
    const by = new Map();
    for (const w of this.section(section)) {
      if (!w.coll) continue;
      const c = by.get(w.coll) || { id: w.coll, name: w.meta.s[1], poster: w.meta.s[2], backdrop: w.meta.s[3], count: 0, pop: 0 };
      c.count++;
      c.pop = Math.max(c.pop, w.pop);
      by.set(w.coll, c);
    }
    const out = [...by.values()].filter((c) => c.count >= 2).sort((a, b2) => b2.pop - a.pop).slice(0, 60).map(({ pop, ...c }) => ({
      ...c,
      // "Toy Story - samling", "Toy Story Collection" → "Toy Story"
      name: c.name.replace(/\s*[-–(]?\s*(the\s+)?(collection|samling(en)?|filmserie(n)?|kollektion|filmreihe)\)?\s*$/i, '').trim() || c.name,
      poster: c.poster ? 'https://image.tmdb.org/t/p/w500' + c.poster : '',
      backdrop: c.backdrop ? 'https://image.tmdb.org/t/p/w780' + c.backdrop : ''
    }));
    b.cache.set(key, out);
    return out;
  }

  genres(list) {
    const n = new Map();
    for (const w of list) for (const g of w.genres) n.set(g, (n.get(g) || 0) + 1);
    return [...n].filter(([, c]) => c >= 5).sort((a, b) => b[1] - a[1]).map(([id, count]) => ({ id, count }));
  }

  decades(list) {
    const n = new Map();
    for (const w of list) if (w.year) { const d = Math.floor(w.year / 10) * 10; n.set(d, (n.get(d) || 0) + 1); }
    return [...n].sort((a, b) => b[0] - a[0]).map(([id, count]) => ({ id, count }));
  }

  // Everything the top of a section needs.
  async home(section) {
    this.start();
    const all = this.section(section);
    const shelves = [];
    const add = (id, list, extra = {}, min = 6) => {
      if (list.length >= min) shelves.push({ id, ...extra, total: list.length, items: list.slice(0, SHELF).map((w) => this.item(w)) });
    };
    const popular = this.popular(section);
    add('popular', popular);
    const again = section === 'kids' ? this.again(section) : [];
    add('again', again, {}, 1);
    if (isChristmas()) add('christmas', this.christmas(section));
    add('recent', this.recent(section));
    const last = this.lastWatched(section);
    if (last) {
      // At most a moment's wait for TMDB; if it takes longer the shelf is there next time.
      const like = await Promise.race([this.similar(last), new Promise((r) => setTimeout(r, 1500, []))]);
      add('like', like, { title: last.e.o.title, kind: last.kind, from: last.e.o.id });
    }
    // Something new to look at every day, from the best 400.
    add('top', dailyShuffle(this.top(section).slice(0, 400), section.length));
    return {
      section,
      count: { vod: all.filter((w) => w.kind === 'vod').length, series: all.filter((w) => w.kind === 'series').length },
      genres: this.genres(all),
      collections: this.collections(section),
      shelves
    };
  }

  // Browse a selection. category: a provider category (with that category's versions).
  browse({ section, kind, category, genre, decade, collection, shelf, id, sort, offset = 0, limit = 60 }) {
    const b = this.get();
    const sorts = SORTS.includes(sort) ? sort : '';
    const key = 'browse|' + [section, kind, category, genre, decade, collection, shelf, id, sorts].map((x) => x || '').join('|');
    let hit = b.cache.get(key);
    if (!hit) {
      let pairs;
      if (category) pairs = (b.byCat.get(category) || []).slice();
      else if (shelf === 'popular') pairs = this.popular(section).slice(0, 400).map((w) => [w, w.e]);
      else if (shelf === 'christmas') pairs = this.christmas(section).map((w) => [w, w.e]);
      else if (shelf === 'top') pairs = this.top(section).slice(0, 400).map((w) => [w, w.e]);
      else if (shelf === 'recent') pairs = this.recent(section).map((w) => [w, w.e]);
      else if (shelf === 'again') pairs = this.again(section).map((w) => [w, w.e]);
      else pairs = (section ? this.section(section) : b.works).map((w) => [w, w.e]);
      if (kind) pairs = pairs.filter(([w]) => w.kind === kind);
      if (collection) pairs = pairs.filter(([w]) => w.coll === Number(collection));
      const inDecade = (w) => !decade || (w.year && Math.floor(w.year / 10) * 10 === Number(decade));
      const inGenre = (w) => !genre || w.genres.has(Number(genre));
      // The choices show what the other filter leaves.
      const genres = this.genres(pairs.filter(([w]) => inDecade(w)).map(([w]) => w));
      const decades = this.decades(pairs.filter(([w]) => inGenre(w)).map(([w]) => w));
      pairs = pairs.filter(([w]) => inDecade(w) && inGenre(w));
      const collator = new Intl.Collator(hubLang(), { numeric: true });
      const by = {
        added: (x, y) => (y[1].o.added || y[0].added) - (x[1].o.added || x[0].added),
        year: (x, y) => (y[0].year || 0) - (x[0].year || 0) || y[0].pop - x[0].pop || y[0].added - x[0].added,
        rating: (x, y) => y[0].score - x[0].score,
        name: (x, y) => collator.compare(x[1].o.title, y[1].o.title),
        popular: (x, y) => y[0].pop - x[0].pop || y[0].added - x[0].added
      };
      // A shelf keeps its own order until you choose another; a film series is shown from the first film.
      if (sorts) pairs.sort(by[sorts]);
      else if (collection) pairs.sort((x, y) => (x[0].year || 0) - (y[0].year || 0));
      else if (!shelf) pairs.sort(by[this.tmdb.enabled && !category ? 'popular' : 'added']);
      hit = { pairs, genres, decades };
      // The list for "watch again" changes without the library being rebuilt.
      if (shelf !== 'again') {
        if (b.cache.size > 120) for (const k of b.cache.keys()) if (k.startsWith('browse|')) b.cache.delete(k);
        b.cache.set(key, hit);
      }
    }
    const out = { total: hit.pairs.length, items: hit.pairs.slice(offset, offset + limit).map(([w, e]) => this.item(w, e)) };
    if (!offset) {
      out.genres = hit.genres;
      out.decades = hit.decades;
    }
    return out;
  }

  // Works like w, best first: the same film series, TMDB's recommendations, then the same genres.
  async similar(w, limit = 24) {
    const b = this.get();
    const ok = (x) => x !== w && (!w.kids || x.kids);
    const out = new Set();
    if (w.coll) for (const x of b.works) if (x.coll === w.coll && ok(x)) out.add(x);
    if (w.tid && this.tmdb.enabled) {
      for (const r of await this.recommendations(w)) {
        const x = b.byId.get(w.kind + ':' + r.id) || b.byTitle.get(w.kind + '|' + r.t + '|' + r.y);
        if (x && ok(x)) out.add(x);
      }
    }
    if (out.size < limit && w.genres.size) {
      const list = [];
      for (const x of b.works) {
        if (x.kind !== w.kind || x.kids !== w.kids || !ok(x) || out.has(x) || !x.genres.size) continue;
        let same = 0;
        for (const g of w.genres) if (x.genres.has(g)) same++;
        if (same < Math.min(2, w.genres.size)) continue;
        const years = w.year && x.year ? Math.abs(w.year - x.year) : 20;
        list.push([x, same / Math.max(w.genres.size, x.genres.size) * 4 + x.score / 3 - years / 15 + Math.min(1, x.pop / 100)]);
      }
      list.sort((x, y) => y[1] - x[1]);
      for (const [x] of list.slice(0, limit)) out.add(x);
    }
    return [...out].slice(0, limit);
  }

  async recommendations(w) {
    const key = w.kind + ':' + w.tid;
    const hit = this.recs.get(key);
    if (hit && Date.now() - hit.at < 7 * DAY) return hit.items;
    let items = [];
    try {
      const r = await this.tmdb.get(`/${w.kind === 'series' ? 'tv' : 'movie'}/${w.tid}/recommendations`, { language: this.tmdb.lang() }, 6000);
      items = ((r && r.results) || []).map((x) => ({ id: x.id, t: matchTitle(x.title || x.name), y: yearOf(x) }));
    } catch (e) {
      if (e.status !== 404) return [];
    }
    if (this.recs.size > 500) this.recs.delete(this.recs.keys().next().value);
    this.recs.set(key, { at: Date.now(), items });
    return items;
  }

  // For the detail page: the versions of the title and more like it.
  async more(kind, id) {
    const w = this.workOf(kind, id);
    if (!w) return { versions: [], items: [] };
    const cats = this.catalog.idx[kind].cats;
    const versions = w.copies.length > 1
      ? w.copies.map((e) => ({ id: e.o.id, title: e.o.title, category: (cats.get(e.o.categoryId) || {}).name || '' }))
      : [];
    return { versions, kids: w.kids, items: (await this.similar(w)).map((x) => this.item(x)) };
  }

  // "Surprise me": something good you have not seen (as far as the hub knows).
  random(section, { kind = '', genre = 0, not = [] } = {}) {
    const seen = new Set(this.watchedKeys());
    for (const p of Object.values(this.store.progress)) seen.add(p.kind === 'episode' ? 'series:' + p.seriesId : 'vod:' + p.id);
    const skip = new Set(not);
    const all = this.section(section).filter((w) => (!kind || w.kind === kind) && (!genre || w.genres.has(Number(genre))) &&
      w.copies.every((e) => !seen.has(w.kind + ':' + e.o.id) && !skip.has(e.o.id)));
    if (!all.length) return null;
    // The better half, and at least 40 titles so that it does not become the same ones every time.
    const best = all.filter((w) => w.e.o.poster).sort((a, b) => b.score - a.score);
    const pool = (best.length ? best : all).slice(0, Math.max(40, Math.min(1500, Math.ceil(best.length / 2))));
    return this.item(pool[Math.floor(Math.random() * pool.length)]);
  }

  // --- TMDB in the background ------------------------------------------------------------------

  status() {
    const works = this.get().works;
    return { titles: works.length, known: works.filter((w) => w.meta || (this.meta[w.tkey] || {}).x).length, running: this.running };
  }

  start() {
    if (this.running || this.stopped || !this.tmdb.enabled || Date.now() < this.pausedUntil) return;
    this.running = true;
    this.run().catch((e) => {
      warn(`library: ${e.message}`);
      // Wrong key, no internet or too many requests: try again later.
      this.pausedUntil = Date.now() + 10 * 60e3;
    }).finally(() => {
      this.running = false;
      this.changed(true);
    });
  }

  stop() {
    this.stopped = true;
  }

  async run() {
    await this.fetchLists();
    // Children's titles first (they need an age limit), then the newest.
    const need = this.get().works.filter((w) => {
      const m = this.meta[w.tkey];
      return !m || !m.full || Date.now() - m.t > (m.x ? MISS_TTL : META_TTL);
    }).sort((a, b) => b.kids - a.kids || b.added - a.added);
    if (!need.length) return;
    log(`library: looking up ${need.length} titles on TMDB`);
    let last = Date.now();
    let failed = 0;
    for (const w of need) {
      if (this.stopped || !this.tmdb.enabled) return;
      try {
        await this.lookup(w);
        failed = 0;
      } catch (e) {
        // One bad answer is skipped; several in a row means something is wrong.
        if (e.status === 401 || e.status === 429 || ++failed >= 5) throw e;
      }
      if (Date.now() - last > REBUILD_MS) {
        last = Date.now();
        this.changed();
      }
      await new Promise((r) => setTimeout(r, this.step));
    }
    log(`library: done, ${need.length} titles looked up`);
  }

  async lookup(w) {
    const type = w.kind === 'series' ? 'tv' : 'movie';
    const language = this.tmdb.lang();
    const extra = type === 'tv' ? 'content_ratings' : 'release_dates';
    const details = async (id) => {
      try {
        return await this.tmdb.get(`/${type}/${id}`, { language, append_to_response: extra }, 8000);
      } catch (e) {
        if (e.status === 404) return null;
        throw e;
      }
    };
    let x = w.tid ? await details(w.tid) : null;
    if (!x) {
      const e = w.copies[0];
      const params = { query: w.n, language, include_adult: 'false' };
      if (w.year) params[type === 'tv' ? 'first_air_date_year' : 'year'] = String(w.year);
      const r = await this.tmdb.get(`/search/${type}`, params, 8000);
      const found = ((r && r.results) || []).find((c) => {
        const same = [c.title, c.name, c.original_title, c.original_name].some((t) => t && matchTitle(t) === w.n);
        const near = !w.year || !yearOf(c) || Math.abs(yearOf(c) - w.year) <= 1;
        return near && (same || (w.year && yearOf(c) === w.year && r.results.length === 1));
      });
      if (found) x = (await details(found.id)) || found;
      else if (e) x = null;
    }
    const m = x ? metaFrom(x) : { x: 1, t: Date.now() };
    m.full = 1;
    for (const e of w.copies) this.meta[w.kind + '|' + e.mt + '|' + (e.o.year || '')] = m;
  }

  async fetchLists() {
    const want = {
      'trend.vod': ['/trending/movie/week', {}, 8],
      'trend.series': ['/trending/tv/week', {}, 8],
      'kids.vod': ['/discover/movie', { with_genres: String(FAMILY), sort_by: 'popularity.desc' }, 10],
      'kids.series': ['/discover/tv', { with_genres: `${KIDS_GENRE}|${FAMILY}`, sort_by: 'popularity.desc' }, 10]
    };
    if (isChristmas()) want['xmas.vod'] = ['/discover/movie', { with_keywords: String(CHRISTMAS), sort_by: 'popularity.desc' }, 15];
    const language = this.tmdb.lang();
    let fetched = 0;
    for (const [name, [path, params, pages]] of Object.entries(want)) {
      const old = this.lists[name];
      if (old && old.lang === language && Date.now() - old.at < LIST_TTL) continue;
      const items = [];
      for (let page = 1; page <= pages; page++) {
        if (this.stopped) return;
        const r = await this.tmdb.get(path, { ...params, language, page: String(page) }, 8000);
        for (const x of (r && r.results) || []) items.push({ m: metaFrom(x), t: matchTitle(x.title || x.name), o: matchTitle(x.original_title || x.original_name), y: yearOf(x) || 0 });
        if (!r || page >= r.total_pages) break;
        await new Promise((res) => setTimeout(res, this.step));
      }
      this.lists[name] = { at: Date.now(), lang: language, items };
      fetched++;
    }
    if (fetched) this.changed();
  }

  // New details have come in: rebuild on the next request and save.
  changed(final = false) {
    this.metaGen++;
    // Titles that no longer exist at the provider are forgotten when they are due for a new lookup.
    if (final) for (const k of Object.keys(this.meta)) if (Date.now() - this.meta[k].t > META_TTL + 30 * DAY) delete this.meta[k];
    this.saving = (this.saving || Promise.resolve()).then(() =>
      writeAtomic(this.file, JSON.stringify({ meta: this.meta, lists: this.lists })).catch((e) => warn('could not save library.json', e.message)));
  }

  async flush() {
    this.stop();
    if (this.running) this.changed();
    if (this.saving) await this.saving;
  }
}
