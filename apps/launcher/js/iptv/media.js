/*
 * Movies, Series and Kids — like the TV app on Apple TV: a large background image with the title of what has
 * focus, and shelves that load as they approach the screen. First favourites and Continue watching, then (with a
 * hub that has the media library) popular, genres, recently added, highly rated …, and last one shelf per visible
 * category, exactly as the provider has them. Kids has the films and series from the children's categories;
 * Movies and Series have the rest. The detail page shows the plot, the cast, more like it and – for series –
 * seasons and episodes.
 *
 *   IPTV.media.openDetail(kind, item, opts)   kind: 'vod' | 'series'
 *   IPTV.media.resume(progress, opts)          continue watching (from the home screen or the shelf)
 *   IPTV.media.surprise(section, query)        something at random (hub)
 *   IPTV.media.posterHtml(item, kind, i) · posterMenu(item, kind, extra) · toggleFavorite(kind, item) · genreName(id)
 * The grid with everything in a category or genre is in library.js.
 */
(function (global) {
  'use strict';

  const IPTV = global.IPTV;
  const u = IPTV.u;
  const esc = u.esc;
  const src = () => IPTV.source;

  const PAGE = 30;
  const SHELF_TOP = 600;     // position of the first shelf while the hero is visible
  const SHELF_FOCUS_Y = 168; // the focused shelf ends up here once you have scrolled down
  const INFO_DWELL = 650;
  const HOME_TTL = 5 * 60 * 1000; // how long the library's shelves are used before they are fetched again

  // --- Shared: info cache ----------------------------------------------------------------

  const infoCache = {};
  const infoOrder = [];
  function info(kind, id) {
    const key = kind + '|' + id;
    if (infoCache[key]) return infoCache[key];
    const p = (kind === 'vod' ? src().vodInfo(id) : src().seriesInfo(id)).catch((e) => {
      delete infoCache[key];
      throw e;
    });
    infoCache[key] = p;
    infoOrder.push(key);
    if (infoOrder.length > 120) delete infoCache[infoOrder.shift()];
    return p;
  }

  const ratingText = (r) => (Math.round(r * 10) / 10).toLocaleString(I18n.locale);

  function metaLine(it, extra) {
    const parts = [];
    if (it.year) parts.push(String(it.year));
    if (it.rating) parts.push('<span class="md-star">' + u.icon('star-fill') + '</span>' + ratingText(it.rating));
    if (it.duration) parts.push(u.duration(it.duration));
    if (extra) parts.push(extra);
    if (it.genre) parts.push(esc(String(it.genre).split(/\s*[,/]\s*/).slice(0, 2).join(', ')));
    return parts.join('<span class="md-dot">·</span>');
  }

  const kindOf = (it, fallback) => (it && (it.kind === 'vod' || it.kind === 'series') ? it.kind : fallback);
  const favKindOf = (kind) => (kind === 'series' ? 'series' : 'vod');

  // Genres by TMDB's number. Unknown ones are left out.
  const GENRES = {
    28: [6, tr('media.genre.action')], 12: [28, tr('media.genre.adventure')], 16: [196, tr('media.genre.animation')],
    35: [44, tr('media.genre.comedy')], 80: [262, tr('media.genre.crime')], 99: [158, tr('media.genre.documentary')],
    18: [222, tr('media.genre.drama')], 10751: [330, tr('media.genre.family')], 14: [276, tr('media.genre.fantasy')],
    36: [34, tr('media.genre.history')], 27: [352, tr('media.genre.horror')], 10402: [308, tr('media.genre.music')],
    9648: [240, tr('media.genre.mystery')], 10749: [342, tr('media.genre.romance')], 878: [188, tr('media.genre.scifi')],
    53: [212, tr('media.genre.thriller')], 10752: [80, tr('media.genre.war')], 37: [22, tr('media.genre.western')],
    10764: [172, tr('media.genre.reality')], 10766: [318, tr('media.genre.soap')], 10767: [52, tr('media.genre.talk')]
  };
  // No tile under Kids: everything there is family, and nobody looks for horror, crime, war or talk shows there.
  const NOT_KIDS = [10751, 27, 53, 80, 10752, 10766, 10767];

  const genreName = (id) => (GENRES[id] ? GENRES[id][1] : '');

  const nf = new Intl.NumberFormat(I18n.locale);

  // Year and rating under the focused poster.
  const facts = (it) => [it.year, it.rating ? '★ ' + ratingText(it.rating) : ''].filter(Boolean).join(' · ');

  function posterHtml(it, kind, i) {
    kind = kindOf(it, kind);
    const img = it.poster ? '<img src="' + esc(src().img(it.poster, 320)) + '" data-orig="' + esc(it.poster) + '" alt="" loading="lazy" decoding="async" data-hide-broken>' : '';
    const fav = IPTV.isMediaFavorite && IPTV.isMediaFavorite(kind === 'vod' ? 'vod' : 'series', it.id);
    return '<button class="poster' + (fav ? ' is-fav' : '') + '" data-focusable data-i="' + i + '" data-id="' + esc(it.id) + '">' +
      '<div class="lift-shadow"></div>' +
      '<div class="poster-face">' +
        '<span class="poster-fallback">' + esc(it.title) + '</span>' + img +
        '<i class="poster-star">★</i>' +
        '<i class="shine"></i>' +
      '</div>' +
      '<span class="poster-label"><b>' + esc(it.title) + '</b><small>' + esc(facts(it)) + '</small></span>' +
    '</button>';
  }

  // The last thing on a shelf that has more than it shows.
  const allTile = (total) =>
    '<button class="poster md-all" data-focusable data-act="all">' +
      '<div class="lift-shadow"></div>' +
      '<div class="poster-face">' + u.icon('grid') + '<b>' + tr('media.showAll') + '</b>' + (total ? '<small>' + nf.format(total) + '</small>' : '') + '</div>' +
    '</button>';

  // Genre, "All movies", "Surprise me".
  const linkTile = (t, i) =>
    '<button class="card md-link' + (t.hue == null ? ' is-plain' : '') + '" data-focusable data-i="' + i + '"' + (t.hue == null ? '' : ' style="--h:' + t.hue + '"') + '>' +
      '<div class="lift-shadow"></div>' +
      '<div class="card-face">' + (t.icon ? u.icon(t.icon) : '') + '<b>' + esc(t.title) + '</b>' + (t.count ? '<small>' + nf.format(t.count) + '</small>' : '') + '</div>' +
    '</button>';

  const collectionCard = (c, i) => {
    const pic = c.backdrop || c.poster;
    return '<button class="card md-card md-coll" data-focusable data-i="' + i + '">' +
      '<div class="lift-shadow"></div>' +
      '<div class="card-face">' +
        '<span class="poster-fallback">' + esc(c.name) + '</span>' +
        (pic ? '<img src="' + esc(src().img(pic, 480)) + '" data-orig="' + esc(pic) + '" alt="" loading="lazy" decoding="async" data-hide-broken>' : '') +
        '<i class="shine"></i>' +
      '</div>' +
      '<span class="card-label"><b>' + esc(c.name) + '</b><small>' + tr('media.movieCount', { n: c.count }) + '</small></span>' +
    '</button>';
  };

  function toggleFavorite(kind, it) {
    if (!it) return;
    const k = favKindOf(kindOf(it, kind));
    const was = IPTV.isMediaFavorite(k, it.id);
    IPTV.toggleMediaFavorite(k, it);
    UI.toast(was ? tr('media.favRemoved', { name: it.title }) : tr('media.favAdded', { name: it.title }));
  }

  // Hold OK on a poster (shelves and the grid). extra: more choices.
  function posterMenu(it, kind, extra) {
    const k = kindOf(it, kind);
    const fav = IPTV.isMediaFavorite(favKindOf(k), it.id);
    UI.menu({
      title: it.title,
      subtitle: it.year ? String(it.year) : '',
      items: [
        { label: tr('media.showDetails'), action: () => detail.open(k, it) },
        { label: fav ? tr('media.removeFavourite') : tr('media.addFavourite'), action: () => toggleFavorite(k, it) }
      ].concat(extra || [])
    });
  }

  function progressCard(p, i) {
    const pic = p.backdrop || p.still || p.poster;
    const pct = p.duration ? Math.round((p.position / p.duration) * 100) : 0;
    const left = p.duration ? tr('media.minutesLeft', { n: Math.max(1, Math.round((p.duration - p.position) / 60)) }) : '';
    const title = p.kind === 'episode' && p.seriesTitle ? p.seriesTitle : p.title;
    const sub = p.kind === 'episode' && p.season ? tr('media.seasonEpisodeShort', { season: p.season, episode: p.episode }) + (p.title && p.seriesTitle ? ' · ' + p.title : '') : left;
    return '<button class="card md-card" data-focusable data-i="' + i + '" data-id="' + esc(p.id) + '">' +
      '<div class="lift-shadow"></div>' +
      '<div class="card-face">' +
        '<span class="poster-fallback">' + esc(title) + '</span>' +
        (pic ? '<img src="' + esc(src().img(pic, 480)) + '" data-orig="' + esc(pic) + '" alt="" loading="lazy" decoding="async" data-hide-broken>' : '') +
        '<span class="md-card-shade"></span>' +
        '<span class="md-card-play">' + u.icon('play') + '</span>' +
        '<span class="progress md-card-progress"><i style="--p:' + pct + '%"></i></span>' +
        '<i class="shine"></i>' +
      '</div>' +
      '<span class="card-label"><b>' + esc(title) + '</b><small>' + esc(sub || left) + '</small></span>' +
    '</button>';
  }

  // --- Browsing (one per tab) ---------------------------------------------------------------

  // section: 'movies' (kinds vod) | 'series' | 'kids' (both, only from children's categories)
  function browser(section) {
    const tabName = section;
    const kids = section === 'kids';
    const kinds = kids ? ['vod', 'series'] : [section === 'series' ? 'series' : 'vod'];
    const kind = kinds[0];
    const root = IPTV.ui.el.querySelector('[data-pane="' + tabName + '"]');
    const L = kind === 'vod'
      ? { none: tr('media.movies.none'), noneHere: tr('media.movies.noneHere'), providerNone: tr('media.movies.providerNone'), loadFailed: tr('media.movies.loadFailed') }
      : { none: tr('media.series.none'), noneHere: tr('media.series.noneHere'), providerNone: tr('media.series.providerNone'), loadFailed: tr('media.series.loadFailed') };
    root.innerHTML =
      '<div class="md-hero">' +
        '<div class="md-bd"></div><div class="md-bd"></div>' +
        '<div class="md-hero-shade"></div>' +
        '<div class="md-hero-info">' +
          '<p class="md-hero-kicker"></p>' +
          '<h1 class="md-hero-title"></h1>' +
          '<p class="md-hero-meta"></p>' +
          '<p class="md-hero-plot"></p>' +
        '</div>' +
      '</div>' +
      '<div class="md-page"><div class="md-track"></div></div>' +
      '<div class="md-topfade"></div>' +
      '<div class="md-message" hidden></div>';

    const q = (sel) => root.querySelector(sel);
    const track = q('.md-track');
    const bds = root.querySelectorAll('.md-bd');

    // shelf: { id, title, kind, mkind, items, total, loading, el, loaded, query }
    //   kind   favorites | continue | recent | cat (loaded here) · lib | tiles | colls (from the hub's library)
    //   mkind  vod | series for shelves with one of them
    //   query  what "Show all" opens in the grid
    let shelves = [];
    let built = false;
    let builtSig = '';
    let shown = false;
    let shelfIndex = 0;
    let heroItem = null;
    let heroTimer = null;
    let infoTimer = null;
    let bdIndex = 0;
    let bdUrl = '';
    // The library's shelves for this section: { at, data, sig, promise }
    const lib = { at: 0, data: null, sig: '', promise: null };
    let waiting = false;        // for the library, before the first shelves
    let enterWhenBuilt = false; // OK on the tab was pressed while waiting
    let keepPlace = false;      // the next rebuild happens under you: stay on the same shelf

    function message(kindOf, text) {
      const box = q('.md-message');
      root.classList.add('has-message');
      box.hidden = false;
      if (kindOf === 'loading') box.innerHTML = '<div class="spinner"></div>';
      else if (kindOf === 'setup') box.innerHTML = '<div class="tv-msg-icon">' + u.icon(kind === 'vod' ? 'film' : 'series') + '</div><h2 class="tv-msg-title">' + tr('media.setupTitle') + '</h2><p class="tv-msg-text">' + tr('media.setupText') + '</p><div class="tv-msg-actions"><button class="btn" data-focusable data-act="settings">' + u.icon('gear') + '<span>' + tr('media.openSettings') + '</span></button></div>';
      else if (kindOf === 'empty') box.innerHTML = '<div class="tv-msg-icon">' + u.icon(kind === 'vod' ? 'film' : 'series') + '</div><h2 class="tv-msg-title">' + L.none + '</h2><p class="tv-msg-text">' + (IPTV.mode() === 'hub' ? tr('media.pickCategories', { url: esc(IPTV.hubUrl()) + '/' }) : L.providerNone) + '</p>';
      else box.innerHTML = '<div class="tv-msg-icon is-error">' + u.icon('signal') + '</div><h2 class="tv-msg-title">' + L.loadFailed + '</h2><p class="tv-msg-text">' + esc(text || '') + '</p><div class="tv-msg-actions"><button class="btn" data-focusable data-act="retry">' + u.icon('refresh') + '<span>' + tr('common.retry') + '</span></button></div>';
    }

    function hideMessage() {
      q('.md-message').hidden = true;
      root.classList.remove('has-message');
    }

    // The section's own part of Continue watching and the favourites.
    const mine = (it, k) => IPTV.hasKids() ? IPTV.isKidsItem(k, it) === kids : !kids;

    function continueItems() {
      return IPTV.continueWatching().filter((p) => kinds.indexOf(p.kind === 'vod' ? 'vod' : 'series') >= 0 && mine(p, p.kind === 'vod' ? 'vod' : 'series'));
    }

    function favItems() {
      const out = [];
      kinds.forEach((k) => IPTV.mediaFavorites(favKindOf(k)).forEach((it) => { if (mine(it, k)) out.push(Object.assign({ kind: k }, it, { kind: k })); }));
      return out;
    }

    const cats = () => {
      const out = [];
      kinds.forEach((k) => IPTV.sectionCategories(k, kids).forEach((c) => out.push(Object.assign({ mkind: k }, c))));
      return out;
    };

    // --- The hub's library (popular, genres, recently added …)

    // Fetches the shelves if they are missing or old. Resolves to true if they have changed.
    function loadLibrary() {
      if (!IPTV.hasLibrary()) {
        const had = !!lib.data;
        lib.data = null;
        lib.sig = '';
        return Promise.resolve(had);
      }
      if (lib.data && Date.now() - lib.at < HOME_TTL) return Promise.resolve(false);
      if (!lib.promise) {
        lib.promise = src().libraryHome(section).then((d) => {
          const sig = JSON.stringify([d.shelves.map((s) => [s.id, s.title, s.total, s.items.map((x) => x.id)]), d.genres, d.collections.map((c) => [c.id, c.count])]);
          const changed = sig !== lib.sig;
          lib.at = Date.now();
          lib.data = d;
          lib.sig = sig;
          return changed;
        }, () => false).then((changed) => { lib.promise = null; return changed; });
      }
      return lib.promise;
    }

    const LIB_TITLES = {
      popular: () => tr(kids ? 'media.shelf.popularKids' : 'media.shelf.popular'),
      again: () => tr('media.shelf.again'),
      christmas: () => tr('media.shelf.christmas'),
      recent: () => tr('media.recentlyAdded'),
      top: () => tr('media.shelf.top'),
      like: (s) => tr('media.shelf.like', { title: s.title || '' })
    };

    function libraryShelves() {
      const d = lib.data;
      if (!d) return [];
      const out = d.shelves.filter((s) => LIB_TITLES[s.id]).map((s) => ({
        id: 'lib:' + s.id, title: LIB_TITLES[s.id](s), kind: 'lib', items: s.items, total: s.total, loaded: true,
        query: s.id === 'like' || s.total <= s.items.length ? null : { section, shelf: s.id }
      }));
      const tiles = [{ act: 'surprise', icon: 'shuffle', title: tr('media.surprise') }];
      if (d.count.vod) tiles.push({ title: tr('media.allMovies'), icon: 'film', count: d.count.vod, query: { section, kind: 'vod' } });
      if (d.count.series) tiles.push({ title: tr('media.allSeries'), icon: 'series', count: d.count.series, query: { section, kind: 'series' } });
      d.genres.forEach((g) => {
        if (!GENRES[g.id] || (kids && NOT_KIDS.includes(g.id))) return;
        tiles.push({ title: GENRES[g.id][1], hue: GENRES[g.id][0], count: g.count, query: { section, genre: g.id } });
      });
      // Browse goes second: close to the top, but after something to look at straight away.
      out.splice(Math.min(1, out.length), 0, { id: 'lib:tiles', title: tr('media.shelf.browse'), kind: 'tiles', items: tiles, total: tiles.length, loaded: true });
      if (d.collections.length >= 3) {
        const at = kids ? 2 : out.length;
        out.splice(at, 0, { id: 'lib:colls', title: tr('media.shelf.collections'), kind: 'colls', items: d.collections, total: d.collections.length, loaded: true });
      }
      return out;
    }

    const RENDER = {
      continue: progressCard,
      tiles: linkTile,
      colls: collectionCard
    };
    const itemHtml = (s, it, n) => (RENDER[s.kind] ? RENDER[s.kind](it, n) : posterHtml(it, s.mkind || kind, n));
    const shelfHtml = (s) => s.items.map((it, n) => itemHtml(s, it, n)).join('') + (s.query && s.total > s.items.length ? allTile(s.total) : '');

    function build() {
      const list = [];
      const cont = continueItems();
      const favs = favItems();
      const all = cats();
      if (favs.length) list.push({ id: 'favorites', title: tr('media.favourites'), kind: 'favorites', items: favs, total: favs.length, loaded: true });
      if (cont.length) list.push({ id: 'continue', title: tr('media.continueWatching'), kind: 'continue', items: cont, total: cont.length, loaded: true });
      if (lib.data) Array.prototype.push.apply(list, libraryShelves());
      else if (all.length) kinds.forEach((k) => list.push({ id: 'recent:' + k, title: kids ? tr(k === 'vod' ? 'media.recentMovies' : 'media.recentSeries') : tr('media.recentlyAdded'), kind: 'recent', mkind: k, items: [], total: null }));
      all.forEach((c) => list.push({
        id: c.mkind + ':' + c.id, catId: c.id, title: c.name, kind: 'cat', mkind: c.mkind, items: [], total: c.count != null ? c.count : null,
        query: { category: String(c.id), kind: c.mkind }
      }));
      // Stay on the same shelf and title when the shelves are rebuilt under you (a first favourite, a moved category).
      const was = keepPlace ? shelves[shelfIndex] : null;
      const wasOn = was && was.el && was.el.querySelector('[data-last-focus]');
      keepPlace = false;
      if (was) {
        shelves.forEach((old) => {
          const s = old.loaded && old.items.length ? list.find((x) => x.id === old.id) : null;
          if (s && !s.loaded) Object.assign(s, { items: old.items, total: old.total, loaded: true });
        });
      }
      shelves = list;
      let at = was ? shelves.findIndex((s) => s.id === was.id) : -1;
      // The shelf itself is gone: the one that took its place.
      if (was && at < 0 && shelves[shelfIndex] && shelves[shelfIndex].loaded) at = shelfIndex;
      track.innerHTML = shelves.map((s, i) =>
        // ◀ ▶ stays within the shelf (▲ ▼ are handled by onKey) – so shelves off screen are never measured.
        '<section class="md-shelf' + (s.kind === 'continue' || s.kind === 'colls' ? ' is-cards' : s.kind === 'tiles' ? ' is-links' : '') + '" data-si="' + i + '" data-nav-lock="left right">' +
          '<h2 class="shelf-title">' + esc(s.title) + (s.kind === 'cat' ? '<small>' + (kids ? tr(s.mkind === 'vod' ? 'media.moviesWord' : 'media.seriesWord') + (s.total ? ' · ' : '') : '') + (s.total ? nf.format(s.total) : '') + '</small>' : '') + '</h2>' +
          '<div class="shelf-viewport"><div class="shelf-track" data-scroll-track data-scroll-edge="120" data-remember-focus>' +
            (s.loaded ? shelfHtml(s) : skeleton()) +
          '</div></div>' +
        '</section>'
      ).join('');
      shelves.forEach((s, i) => { s.el = track.children[i]; });
      built = true;
      builtSig = sigOf();
      shelfIndex = Math.max(0, at);
      scrollTo(shelfIndex, true);
      if (at >= 0 && wasOn) {
        const same = [...shelves[at].el.querySelectorAll('[data-focusable]')].find((el) => ['data-id', 'data-act'].some((a) => el.hasAttribute(a) && el.getAttribute(a) === wasOn.getAttribute(a)));
        if (same) same.setAttribute('data-last-focus', '');
      }
      // Something in the hero straight away (also when the first shelf did not have to be loaded).
      const first = shelves[0] && shelves[0].loaded && shelves[0].kind !== 'tiles' ? shelves[0].items[0] : null;
      if (first && !heroItem) setHero(first);
      for (let i = shelfIndex; i < Math.min(shelfIndex + 3, shelves.length); i++) loadShelf(i);
    }

    function skeleton() {
      let h = '';
      for (let i = 0; i < 7; i++) h += '<span class="poster is-skeleton"><span class="poster-face"></span></span>';
      return h;
    }

    // One page per shelf; the rest is behind "Show all" (nobody walks sideways through 6,000 films).
    function loadShelf(i) {
      const s = shelves[i];
      if (!s || s.loading || s.loaded) return;
      s.loading = true;
      const recent = s.kind === 'recent';
      const fn = s.mkind === 'series' ? src().seriesList : src().vodList;
      // Without the library "recently added" has every category: take more and keep the section's own.
      fn({ category: recent ? 'recent' : s.catId, offset: 0, limit: recent && IPTV.hasKids() ? 200 : PAGE, sort: recent ? 'added' : undefined })
        .then((r) => {
          s.loading = false;
          let items = (r && r.items) || [];
          if (recent) items = items.filter((it) => mine(it, s.mkind)).slice(0, PAGE);
          s.total = !recent && r && r.total != null ? r.total : s.total;
          s.items = items;
          s.loaded = true;
          const t = s.el.querySelector('.shelf-track');
          if (!items.length) {
            s.el.classList.add('is-empty');
            t.innerHTML = '<p class="md-shelf-empty">' + L.noneHere + '</p>';
            return;
          }
          t.innerHTML = shelfHtml(s);
          if (i === shelfIndex && Nav.current() && Nav.current().classList.contains('is-skeleton')) focusShelf(i);
          if (i === 0 && !heroItem) setHero(items[0]);
        })
        .catch((err) => {
          s.loading = false;
          s.el.querySelector('.shelf-track').innerHTML = '<p class="md-shelf-empty">' + tr('media.loadFailedDetail', { error: esc(err.message) }) + '</p>';
        });
    }

    // --- Vertical scrolling (our own, so that the hero shows at the first shelf)

    function scrollTo(i, instant) {
      const s = shelves[i];
      let y = 0;
      if (s && i > 0) y = -(SHELF_TOP + s.el.offsetTop - SHELF_FOCUS_Y);
      root.classList.toggle('is-scrolled', i > 0);
      track.style.transition = instant ? 'none' : '';
      track.style.transform = 'translate3d(0,' + (SHELF_TOP + y) + 'px,0)';
      if (instant) void track.offsetHeight;
    }

    function focusShelf(i) {
      const s = shelves[i];
      if (!s) return null;
      const t = s.el.querySelector('.shelf-track');
      const target = t.querySelector('[data-last-focus]') || t.querySelector('[data-focusable]');
      if (target) Nav.focus(target, { force: true });
      return target;
    }

    // --- The hero (background + title for what has focus)

    function setBackdrop(url) {
      if (url === bdUrl) return;
      bdUrl = url;
      const apply = () => {
        if (bdUrl !== url) return;
        const next = bds[bdIndex ^ 1];
        next.style.backgroundImage = url ? 'url("' + url.replace(/"/g, '%22') + '")' : 'none';
        next.classList.add('is-on');
        bds[bdIndex].classList.remove('is-on');
        bdIndex ^= 1;
      };
      if (!url) { apply(); return; }
      const img = new Image();
      // Decode before the cross-fade, so that it does not stutter on the TV.
      img.onload = () => (img.decode ? img.decode().then(apply, apply) : apply());
      img.onerror = () => {
        if (bdUrl === url) { bdUrl = ''; setBackdrop(''); }
      };
      img.src = url;
    }

    function setHero(it, full) {
      heroItem = it;
      if (!it) return;
      const isProgress = it.position != null;
      const title = isProgress && it.kind === 'episode' && it.seriesTitle ? it.seriesTitle : it.title;
      q('.md-hero-kicker').textContent = isProgress ? tr('media.continueWatching') : '';
      q('.md-hero-title').textContent = title || '';
      q('.md-hero-title').classList.toggle('is-long', String(title || '').length > 28);
      q('.md-hero-meta').innerHTML = isProgress
        ? (it.kind === 'episode' && it.season ? tr('media.seasonEpisode', { season: it.season, episode: it.episode }) + (it.title ? ' · ' + esc(it.title) : '') : (it.duration ? tr('media.minutesLeft', { n: Math.max(1, Math.round((it.duration - it.position) / 60)) }) : ''))
        : metaLine(full || it);
      q('.md-hero-plot').textContent = (full && full.plot) || '';
      const pic = (full && full.backdrop) || it.backdrop || it.still || '';
      const fallback = (full && full.poster) || it.poster || '';
      root.classList.toggle('is-poster-bg', !pic && !!fallback);
      setBackdrop(pic ? src().img(pic, 1280) : fallback ? src().img(fallback, 640) : '');
    }

    function itemAt(el) {
      const sh = el.closest('.md-shelf');
      if (!sh) return null;
      const s = shelves[+sh.getAttribute('data-si')];
      return s ? s.items[+el.getAttribute('data-i')] : null;
    }

    root.addEventListener('nav:focus', (e) => {
      const t = e.target;
      const sh = t.closest('.md-shelf');
      if (!sh) return;
      const si = +sh.getAttribute('data-si');
      if (si !== shelfIndex) {
        shelfIndex = si;
        scrollTo(si);
        for (let k = si; k <= si + 2; k++) loadShelf(k);
      }
      const shelf = shelves[si];
      const it = shelf && (shelf.kind === 'tiles' || shelf.kind === 'colls') ? null : itemAt(t);
      clearTimeout(heroTimer);
      clearTimeout(infoTimer);
      if (!it) return;
      heroTimer = setTimeout(() => setHero(it), 140);
      // The plot and background come from the info page – fetch them once focus has rested for a while.
      if (it.position == null) {
        infoTimer = setTimeout(() => {
          info(kindOf(it, shelf.mkind || kind), it.id).then((full) => { if (heroItem === it) setHero(it, full); }, () => {});
        }, INFO_DWELL);
      }
    });

    function openAll(s) {
      if (s && s.query) IPTV.library.open({ title: s.title, query: s.query, kind: s.mkind || kind, kids });
    }

    root.addEventListener('nav:activate', (e) => {
      const t = e.target;
      const act = t.getAttribute('data-act');
      if (act === 'settings') { Router.go('settings', { section: 'iptv-source' }); return; }
      if (act === 'retry') { IPTV.reload(); message('loading'); return; }
      const sh = t.closest('.md-shelf');
      const s = sh && shelves[+sh.getAttribute('data-si')];
      if (act === 'all') { openAll(s); return; }
      const it = itemAt(t);
      if (!it) return;
      if (s.kind === 'tiles') {
        if (it.act === 'surprise') surprise(section);
        else IPTV.library.open({ title: it.title, query: it.query, kind: it.query.kind || kind, kids });
      } else if (s.kind === 'colls') {
        IPTV.library.open({ title: it.name, query: { section, collection: it.id }, kind: 'vod', kids });
      } else if (it.position != null) resume(it);
      else detail.open(kindOf(it, s.mkind || kind), it);
    });

    // Hold OK on a title in a category: the category as well.
    function categoryItems(s) {
      if (!s || s.kind !== 'cat') return [];
      return [
        { label: tr('media.showAllIn', { name: s.title }), action: () => openAll(s) },
        { label: kids ? tr('media.moveFromKids') : tr('media.moveToKids'), action: () => {
          IPTV.setKidsCategory(s.mkind, s.catId, !kids);
          UI.toast(kids ? tr('media.movedFromKids', { name: s.title }) : tr('media.movedToKids', { name: s.title }), 4000);
        } }
      ];
    }

    root.addEventListener('nav:longpress', (e) => {
      const it = itemAt(e.target);
      if (!it) return;
      const s = shelves[+e.target.closest('.md-shelf').getAttribute('data-si')];
      if (s.kind === 'tiles' || s.kind === 'colls') return;
      if (it.position == null) {
        posterMenu(it, s.mkind || kind, categoryItems(s));
        return;
      }
      UI.menu({
        title: it.kind === 'episode' && it.seriesTitle ? it.seriesTitle : it.title,
        items: [
          { label: tr('media.continueWatching'), action: () => resume(it) },
          { label: tr('media.showDetails'), action: () => detail.open(it.kind === 'episode' ? 'series' : 'vod', it.kind === 'episode' && it.seriesId ? { id: it.seriesId, title: it.seriesTitle || it.title } : it) },
          { label: tr('media.removeFromContinue'), danger: true, action: () => IPTV.saveProgress(Object.assign({}, it, { position: it.duration || 1, duration: it.duration || 1 }), { final: true, removed: true }) }
        ]
      });
    });

    function show() {
      shown = true;
      if (!IPTV.configured()) { message('setup'); return; }
      const st = IPTV.status();
      if (!cats().length && !continueItems().length) {
        if (st.state === 'loading' || st.state === 'idle') {
          message('loading'); // redrawn via IPTV.onChange / the status event
          return;
        }
        if (st.state === 'error') { message('error', st.error && st.error.message); return; }
        message('empty');
        return;
      }
      hideMessage();
      if (built) {
        // Newer shelves are put in place while you are not in them (e.g. after a film has been watched).
        loadLibrary().then((changed) => {
          const inside = Nav.current() && root.contains(Nav.current());
          if (changed && built && shown && !inside && !IPTV.ui.topScreen()) { heroItem = null; build(); }
        });
        return;
      }
      if (lib.data || !IPTV.hasLibrary()) { if (!IPTV.hasLibrary()) lib.data = null; build(); return; }
      // The hub answers in a few milliseconds; if it does not, the categories are shown without waiting.
      if (waiting) return;
      waiting = true;
      const done = () => {
        if (!waiting) return;
        waiting = false;
        if (built || !shown) return;
        hideMessage();
        build();
        if (enterWhenBuilt) { enterWhenBuilt = false; const f = enter(); if (f) Nav.focus(f, { force: true }); }
      };
      loadLibrary().then(done);
      setTimeout(done, 2500);
      message('loading');
    }

    function enter() {
      if (!built && waiting) { enterWhenBuilt = true; return null; }
      if (root.classList.contains('has-message')) return q('.md-message [data-focusable]');
      if (!built) return null;
      enterWhenBuilt = false;
      return focusShelf(shelfIndex) || null;
    }

    function onKey(name) {
      const cur = Nav.current();
      if (!cur || !root.contains(cur)) return false;
      const sh = cur.closest('.md-shelf');
      if (!sh) return false;
      if (name === 'yellow') {
        const it = itemAt(cur);
        const s = shelves[+sh.getAttribute('data-si')];
        if (it && it.position == null && s.kind !== 'tiles' && s.kind !== 'colls') toggleFavorite(s.mkind || kind, it);
        return true;
      }
      const si = +sh.getAttribute('data-si');
      if (name === 'up' && si === 0) { IPTV.ui.focusTabs(); return true; }
      if (name === 'up' || name === 'down') {
        const j = si + (name === 'up' ? -1 : 1);
        if (j < 0 || j >= shelves.length) return true;
        // Skip empty shelves.
        let k = j;
        while (shelves[k] && shelves[k].el.classList.contains('is-empty')) k += name === 'up' ? -1 : 1;
        if (!shelves[k]) return true;
        loadShelf(k);
        focusShelf(k);
        return true;
      }
      if (name === 'back' && si > 0) {
        focusShelf(0);
        return true;
      }
      return false;
    }

    // New categories/Continue watching from the source. Only rebuild when the categories have changed –
    // otherwise Continue watching is updated in place, so that you do not lose your place.
    const sigOf = () => cats().map((c) => c.mkind + c.id + ':' + (c.count || '')).join('|') + '|' + (lib.data ? 1 : 0);

    // Continue watching and Favourites are updated in place (so that you do not lose your place),
    // but the shelf is added/removed by rebuilding.
    function updateShelf(shelfKind, items, render) {
      const i = shelves.findIndex((x) => x.kind === shelfKind);
      if ((i >= 0) !== !!items.length) return false;
      if (i < 0) return true;
      const sh = shelves[i];
      sh.items = items;
      sh.total = items.length;
      const t = sh.el.querySelector('.shelf-track');
      const focusIn = Nav.current() && t.contains(Nav.current());
      t.innerHTML = items.map(render).join('');
      t.dataset.offset = '0';
      t.style.transform = '';
      if (focusIn) focusShelf(i);
      return true;
    }

    function updateContinue() {
      return updateShelf('continue', continueItems(), progressCard);
    }

    function updateFavorites() {
      if (!updateShelf('favorites', favItems(), (it, n) => posterHtml(it, it.kind, n))) return false;
      // The star badges on the other shelves.
      track.querySelectorAll('.poster[data-id]').forEach((el) => {
        const id = el.getAttribute('data-id');
        el.classList.toggle('is-fav', kinds.some((k) => IPTV.isMediaFavorite(favKindOf(k), id)));
      });
      return true;
    }

    IPTV.onChange((reason) => {
      if (reason === 'favorites') return;
      // Something has been watched, or the catalogue has changed: fetch the library's shelves again next time.
      if (reason !== 'mediaFavorites') lib.at = 0;
      if (reason === 'catalog' || reason === 'categories' || reason === 'config') lib.data = null;
      if (built && sigOf() === builtSig && updateContinue() && updateFavorites()) return;
      const wasIn = Nav.current() && root.contains(Nav.current());
      built = false;
      heroItem = null;
      keepPlace = keepPlace || !!wasIn || !!IPTV.ui.topScreen();
      if (shown && IPTV.ui.tab() === tabName) {
        show();
        if (wasIn) {
          const f = enter();
          if (f) Nav.focus(f, { force: true });
          else IPTV.ui.focusTabs();
        }
      } else {
        track.innerHTML = '';
      }
    });

    IPTV.on('status', () => {
      if (shown && !built && IPTV.ui.tab() === tabName) show();
    });

    IPTV.ui.registerTab(tabName, {
      el: root,
      show,
      resume() { if (!built) show(); },
      hide() {
        shown = false;
        enterWhenBuilt = keepPlace = false;
        clearTimeout(heroTimer);
        clearTimeout(infoTimer);
      },
      enter,
      onKey
    });
  }

  // =========================================================================================
  // Detail page
  // =========================================================================================

  const detail = (function () {
    const root = document.createElement('div');
    root.className = 'md-detail';
    root.hidden = true;
    root.innerHTML =
      '<div class="md-d-bg"></div><div class="md-d-shade"></div>' +
      '<div class="md-d-body">' +
        '<h1 class="md-d-title"></h1>' +
        '<p class="md-d-meta"></p>' +
        '<p class="md-d-plot"></p>' +
        '<p class="md-d-cast"></p>' +
        '<div class="md-d-actions"></div>' +
      '</div>' +
      '<div class="md-d-series" hidden>' +
        '<div class="md-d-seasons" data-scroll-viewport><div class="md-d-seasons-track" data-scroll-track data-scroll-edge="80"></div></div>' +
        '<div class="shelf-viewport md-d-eps"><div class="shelf-track" data-scroll-track data-scroll-edge="120"></div></div>' +
      '</div>' +
      '<div class="md-d-more" hidden data-nav-lock="left right">' +
        '<h2 class="shelf-title">' + tr('media.moreLikeThis') + '</h2>' +
        '<div class="shelf-viewport"><div class="shelf-track" data-scroll-track data-scroll-edge="120" data-remember-focus></div></div>' +
      '</div>' +
      '<div class="md-d-state"></div>';
    const q = (sel) => root.querySelector(sel);

    // more: the hub's { versions, items } for the title · back: titles opened from "More like this" on the way here
    // pick: set when the title came from "Surprise me" ({ section, query, seen })
    const D = { kind: null, item: null, full: null, more: null, back: [], pick: null, season: 0, token: 0, open: false, fromHome: false };
    let seasonTimer = null;

    function epProgress(ep) {
      return IPTV.progressFor(ep.id);
    }

    // Which episode should "Play" start? The one in progress, otherwise the next after the last watched, otherwise the first.
    function nextEpisode(full) {
      const all = [];
      (full.seasons || []).forEach((s) => s.episodes.forEach((e) => all.push(e)));
      const cont = IPTV.continueWatching().find((p) => p.kind === 'episode' && String(p.seriesId) === String(full.id));
      if (cont) {
        const ep = all.find((e) => String(e.id) === String(cont.id));
        if (ep) return { ep, progress: cont };
      }
      return { ep: all[0] || null, progress: null };
    }

    function renderActions() {
      const full = D.full;
      const box = q('.md-d-actions');
      if (!full) { box.innerHTML = ''; return; }
      if (D.kind === 'vod') {
        const p = IPTV.progressFor(full.id);
        box.innerHTML =
          '<button class="btn btn-primary" data-focusable data-act="play">' + u.icon('play') +
            '<span>' + (p ? tr('media.resumeFrom', { time: u.clock(p.position) }) : tr('media.play')) + '</span></button>' +
          (p ? '<button class="btn" data-focusable data-act="restart">' + u.icon('restart') + '<span>' + tr('media.fromStart') + '</span></button>' : '') +
          favButton(full) + extraButtons();
      } else {
        const n = nextEpisode(full);
        const label = n.ep
          ? (n.progress ? tr('media.resumeEpisode', { season: n.ep.season, episode: n.ep.episode }) : tr('media.playEpisode', { season: n.ep.season, episode: n.ep.episode }))
          : tr('media.noEpisodes');
        box.innerHTML =
          '<button class="btn btn-primary" data-focusable data-act="play"' + (n.ep ? '' : ' disabled') + '>' + u.icon('play') + '<span>' + label + '</span></button>' +
          (n.progress ? '<button class="btn" data-focusable data-act="restart">' + u.icon('restart') + '<span>' + tr('media.fromStart') + '</span></button>' : '') +
          favButton(full) + extraButtons();
      }
    }

    // Another version (4K, dubbed …) of the same title, and the next suggestion from "Surprise me".
    function extraButtons() {
      const v = (D.more && D.more.versions) || [];
      return (v.length > 1 ? '<button class="btn" data-focusable data-act="versions">' + u.icon('layout') + '<span>' + tr('media.versions', { n: v.length }) + '</span></button>' : '') +
        (D.pick ? '<button class="btn" data-focusable data-act="again">' + u.icon('shuffle') + '<span>' + tr('media.surpriseAgain') + '</span></button>' : '');
    }

    function versionMenu() {
      const cur = D.item;
      UI.menu({
        title: (D.full || cur).title,
        subtitle: tr('media.versionsHint'),
        stacked: true,
        items: D.more.versions.slice(0, 7).map((v) => ({
          label: v.category || v.title,
          detail: (String(v.id) === String(cur.id) ? tr('media.versionCurrent') + ' · ' : '') + v.title,
          selected: String(v.id) === String(cur.id),
          action: () => { if (String(v.id) !== String(cur.id)) show(D.kind, Object.assign({}, cur, { id: v.id, title: v.title, versions: 0 })); }
        }))
      });
    }

    function renderMore() {
      const items = (D.more && D.more.items) || [];
      const box = q('.md-d-more');
      box.hidden = items.length < 3;
      const t = box.querySelector('.shelf-track');
      t.dataset.offset = '0';
      t.style.transform = '';
      t.innerHTML = box.hidden ? '' : items.map((it, i) => posterHtml(it, D.kind, i)).join('');
    }

    // Arrives a moment after the page: the buttons are redrawn without moving the focus.
    function loadMore(token) {
      D.more = null;
      renderMore();
      if (!IPTV.hasLibrary()) return;
      src().libraryMore(D.kind, D.item.id).then((m) => {
        if (token !== D.token || !D.open) return;
        D.more = m;
        if (m.kids != null) {
          IPTV.rememberKids(D.item.id, m.kids);
          if (D.full) D.full.kids = m.kids;
        }
        renderMore();
        const cur = Nav.current();
        const act = cur && root.contains(cur) ? cur.getAttribute('data-act') : null;
        renderActions();
        if (act && !document.contains(cur)) {
          const f = q('.md-d-actions [data-act="' + act + '"]') || q('.md-d-actions [data-focusable]');
          if (f) Nav.focus(f, { force: true });
        }
      }, () => {});
    }

    function favButton(full) {
      const on = IPTV.isMediaFavorite(D.kind === 'vod' ? 'vod' : 'series', full.id);
      return '<button class="btn btn-icon md-d-fav' + (on ? ' is-on' : '') + '" data-focusable data-act="fav" aria-label="' + tr('media.favourite') + '">' +
        u.icon(on ? 'star-fill' : 'star') + '</button>';
    }

    function render() {
      const it = D.full || D.item || {};
      root.classList.toggle('is-series', D.kind === 'series');
      q('.md-d-title').textContent = it.title || '';
      q('.md-d-title').classList.toggle('is-long', String(it.title || '').length > 26);
      const seasons = D.full && D.full.seasons ? D.full.seasons.length : 0;
      q('.md-d-meta').innerHTML = metaLine(it, D.kind === 'series' && seasons ? tr('media.seasons', { n: seasons }) : '');
      q('.md-d-plot').textContent = it.plot || '';
      q('.md-d-cast').innerHTML = it.cast ? '<span>' + tr('media.cast') + '</span> ' + esc(String(it.cast).split(/\s*,\s*/).slice(0, 5).join(', ')) +
        (it.director ? '<br><span>' + tr('media.director') + '</span> ' + esc(it.director) : '') : (it.director ? '<span>' + tr('media.director') + '</span> ' + esc(it.director) : '');
      const pic = it.backdrop || '';
      const bg = q('.md-d-bg');
      root.classList.toggle('is-poster-bg', !pic && !!it.poster);
      const url = pic ? src().img(pic, 1280) : it.poster ? src().img(it.poster, 640) : '';
      if (bg.getAttribute('data-url') !== url) {
        bg.setAttribute('data-url', url);
        bg.classList.remove('is-on');
        if (url) {
          const img = new Image();
          const show = () => {
            if (bg.getAttribute('data-url') !== url) return;
            bg.style.backgroundImage = 'url("' + url.replace(/"/g, '%22') + '")';
            bg.classList.add('is-on');
          };
          img.onload = () => (img.decode ? img.decode().then(show, show) : show());
          img.src = url;
        } else {
          bg.style.backgroundImage = 'none';
        }
      }
      renderActions();
      q('.md-d-series').hidden = D.kind !== 'series' || !seasons;
      if (D.kind === 'series' && seasons) renderSeasons();
    }

    function renderSeasons() {
      const full = D.full;
      q('.md-d-seasons-track').innerHTML = full.seasons.map((s, i) =>
        '<button class="pill md-season' + (i === D.season ? ' is-active' : '') + '" data-focusable data-season="' + i + '">' + esc(s.name || tr('media.seasonN', { season: s.season })) + '</button>'
      ).join('');
      renderEpisodes();
    }

    function renderEpisodes() {
      const s = D.full.seasons[D.season];
      const t = q('.md-d-eps .shelf-track');
      t.dataset.offset = '0';
      t.style.transform = '';
      if (!s || !s.episodes.length) {
        t.innerHTML = '<p class="md-shelf-empty">' + tr('media.noEpisodesHere') + '</p>';
        return;
      }
      t.innerHTML = s.episodes.map((ep, i) => {
        const p = epProgress(ep);
        const pct = p && p.duration ? Math.round((p.position / p.duration) * 100) : 0;
        const pic = ep.still || D.full.backdrop || D.full.poster;
        return '<button class="card md-ep" data-focusable data-ep="' + i + '">' +
          '<div class="lift-shadow"></div>' +
          '<div class="card-face">' +
            '<span class="poster-fallback">' + ep.episode + '</span>' +
            (pic ? '<img src="' + esc(src().img(pic, 480)) + '" data-orig="' + esc(pic) + '" alt="" loading="lazy" decoding="async" data-hide-broken>' : '') +
            (pct ? '<span class="progress md-card-progress"><i style="--p:' + pct + '%"></i></span>' : '') +
            '<i class="shine"></i>' +
          '</div>' +
          '<span class="card-label"><b>' + ep.episode + '. ' + esc(ep.title) + '</b><small>' +
            esc([ep.duration ? u.duration(ep.duration) : '', ep.plot ? ep.plot : ''].filter(Boolean).join(' · ')) + '</small></span>' +
        '</button>';
      }).join('');
    }

    function selectSeason(i, focusEps) {
      if (!D.full || !D.full.seasons[i]) return;
      D.season = i;
      root.querySelectorAll('.md-season').forEach((b) => b.classList.toggle('is-active', +b.getAttribute('data-season') === i));
      renderEpisodes();
      if (focusEps) {
        const f = q('.md-d-eps [data-focusable]');
        if (f) Nav.focus(f, { force: true });
      }
    }

    function state(kindOf, text) {
      const box = q('.md-d-state');
      if (!kindOf) { box.innerHTML = ''; return; }
      box.innerHTML = kindOf === 'loading' ? '<div class="spinner"></div>' :
        '<div class="md-d-error">' + u.icon('signal') + '<span>' + esc(text || tr('media.loadFailed')) + '</span><button class="btn" data-focusable data-act="retry">' + tr('common.retry') + '</button></div>';
      const f = box.querySelector('[data-focusable]');
      if (f) Nav.focus(f, { force: true });
    }

    function load() {
      const token = ++D.token;
      state('loading');
      loadMore(token);
      return info(D.kind, D.item.id).then((full) => {
        if (token !== D.token) return null;
        D.full = Object.assign({}, D.item, full);
        // Follows with the playback into Continue watching (direct mode and older hubs have no other way to know).
        D.full.kids = D.more && D.more.kids != null ? D.more.kids : IPTV.isKidsItem(D.kind, D.full);
        // Start on the season with the episode in progress.
        if (D.kind === 'series') {
          const n = nextEpisode(D.full);
          D.season = n.ep ? Math.max(0, D.full.seasons.findIndex((s) => s.episodes.indexOf(n.ep) >= 0)) : 0;
        }
        state(null);
        render();
        const f = q('[data-act="play"]:not([disabled])') || q('.md-d-actions [data-focusable]') || q('.md-d-eps [data-focusable]');
        if (f && D.open) Nav.focus(f, { force: true });
        return D.full;
      }).catch((err) => {
        if (token !== D.token) return null;
        state('error', err.message);
        return null;
      });
    }

    function open(kind, item, opts) {
      opts = opts || {};
      D.back = [];
      D.pick = opts.pick || null;
      D.fromHome = !!opts.fromHome;
      return show(kind, item);
    }

    // Show a title on the page (which may already be open with another).
    function show(kind, item) {
      D.kind = kind === 'movies' ? 'vod' : kind;
      D.item = item;
      D.full = null;
      D.more = null;
      D.season = 0;
      root.classList.remove('is-down', 'is-more');
      if (!D.open) {
        D.open = true;
        IPTV.ui.pushScreen({
          name: 'detail',
          el: root,
          onKey,
          onClose() {
            D.open = false;
            D.token++;
            clearTimeout(seasonTimer);
          },
          onResume() {
            if (!D.full) return;
            renderActions();
            if (D.kind === 'series') renderEpisodes();
            const f = q('[data-act="play"]');
            if (f && !(Nav.current() && root.contains(Nav.current()))) Nav.focus(f, { force: true });
          }
        });
      }
      render();
      return load();
    }

    function close() {
      if (!D.open) return;
      if (D.back.length) {
        const b = D.back.pop();
        show(b.kind, b.item);
        return;
      }
      IPTV.ui.popScreen();
      if (D.fromHome) {
        D.fromHome = false;
        Router.back();
      }
    }

    function playMovie(start) {
      const f = D.full;
      IPTV.playback.play({
        id: f.id, kind: 'vod', url: f.url, title: f.title, poster: f.poster, backdrop: f.backdrop,
        duration: f.duration, year: f.year, plot: f.plot || '', genre: f.genre || '', kids: f.kids
      }, { start });
    }

    function playEpisode(ep, start, ask) {
      const f = D.full;
      const all = [];
      f.seasons.forEach((s) => s.episodes.forEach((e) => all.push(e)));
      const i = all.indexOf(ep);
      IPTV.playback.play(episodeMedia(f, ep), {
        start,
        ask: !!ask,
        next: i >= 0 && all[i + 1] ? () => episodeMedia(f, all[i + 1]) : null
      });
    }

    function playAction(restart) {
      if (!D.full) return;
      if (D.kind === 'vod') {
        const p = IPTV.progressFor(D.full.id);
        playMovie(restart || !p ? 0 : p.position);
      } else {
        const n = nextEpisode(D.full);
        if (n.ep) playEpisode(n.ep, restart || !n.progress ? 0 : n.progress.position);
      }
    }

    root.addEventListener('nav:activate', (e) => {
      const t = e.target;
      const act = t.getAttribute('data-act');
      const more = t.closest('.md-d-more');
      if (more) {
        const it = D.more && D.more.items[+t.getAttribute('data-i')];
        if (!it) return;
        D.back = D.back.concat({ kind: D.kind, item: D.item }).slice(-12);
        show(kindOf(it, D.kind), it);
        return;
      }
      if (act === 'versions') { versionMenu(); return; }
      if (act === 'again') { surprise(D.pick.section, D.pick.query, D.pick); return; }
      if (act === 'play') playAction(false);
      else if (act === 'restart') playAction(true);
      else if (act === 'fav') {
        const k = D.kind === 'vod' ? 'vod' : 'series';
        const item = Object.assign({}, D.item || {}, D.full || {});
        const was = IPTV.isMediaFavorite(k, item.id);
        IPTV.toggleMediaFavorite(k, item).then(() => {
          renderActions();
          const f = q('[data-act="fav"]');
          if (f) Nav.focus(f, { force: true });
        });
        UI.toast(was ? tr('media.favRemoved', { name: item.title }) : tr('media.favAdded', { name: item.title }));
      }
      else if (act === 'retry') load();
      else if (t.hasAttribute('data-season')) selectSeason(+t.getAttribute('data-season'), true);
      else if (t.hasAttribute('data-ep')) {
        const ep = D.full.seasons[D.season].episodes[+t.getAttribute('data-ep')];
        const p = epProgress(ep);
        playEpisode(ep, p ? p.position : 0, true);
      }
    });

    root.addEventListener('nav:longpress', (e) => {
      const t = e.target;
      if (t.closest('.md-d-more')) {
        const it = D.more && D.more.items[+t.getAttribute('data-i')];
        if (it) toggleFavorite(D.kind, it);
        t.classList.toggle('is-fav', !!it && IPTV.isMediaFavorite(favKindOf(kindOf(it, D.kind)), it.id));
        return;
      }
      if (!t.hasAttribute('data-ep')) return;
      const ep = D.full.seasons[D.season].episodes[+t.getAttribute('data-ep')];
      const p = epProgress(ep);
      UI.menu({
        title: ep.episode + '. ' + ep.title,
        subtitle: ep.plot ? ep.plot.slice(0, 160) : '',
        items: [
          { label: p ? tr('media.resumeFrom', { time: u.clock(p.position) }) : tr('media.play'), action: () => playEpisode(ep, p ? p.position : 0) },
          p && { label: tr('media.fromStart'), action: () => playEpisode(ep, 0) }
        ]
      });
    });

    root.addEventListener('nav:focus', (e) => {
      const t = e.target;
      root.classList.toggle('is-down', !!t.closest('.md-d-series'));
      root.classList.toggle('is-more', !!t.closest('.md-d-more'));
      if (t.hasAttribute('data-season')) {
        clearTimeout(seasonTimer);
        const i = +t.getAttribute('data-season');
        if (i !== D.season) seasonTimer = setTimeout(() => selectSeason(i), 250);
      }
    });

    function onKey(name) {
      if (name === 'back') {
        close();
        return true;
      }
      const cur = Nav.current();
      if (name === 'up' && cur && cur.closest('.md-d-actions')) return true;
      const series = !q('.md-d-series').hidden;
      // The rows move when the focus changes level, so up and down go by the order on the page.
      if (name === 'down' && cur && !q('.md-d-more').hidden && (cur.closest('.md-d-eps') || (!series && cur.closest('.md-d-actions')))) {
        const f = q('.md-d-more [data-last-focus]') || q('.md-d-more [data-focusable]');
        if (f) Nav.focus(f, { force: true });
        return true;
      }
      if (cur && cur.closest('.md-d-more') && (name === 'up' || name === 'down')) {
        if (name === 'up') {
          const f = (series && (q('.md-d-eps [data-focusable]') || q('.md-season.is-active'))) || q('.md-d-actions [data-focusable]');
          if (f) Nav.focus(f, { force: true });
        }
        return true;
      }
      return false;
    }

    return { open, show, isPick: () => !!(D.open && D.pick), setPick: (p) => { D.pick = p; D.back = []; }, close, isOpen: () => D.open, reload: load };
  })();

  function episodeMedia(full, ep) {
    return {
      id: ep.id, kind: 'episode', url: ep.url, title: ep.title, seriesId: full.id, seriesTitle: full.title,
      season: ep.season, episode: ep.episode, poster: full.poster, backdrop: full.backdrop, still: ep.still,
      duration: ep.duration, plot: ep.plot || full.plot || '', kids: full.kids
    };
  }

  // "Surprise me": something good you have not seen. query: { kind, genre }.
  let picking = false;
  function surprise(section, query, prev) {
    if (picking) return;
    picking = true;
    const seen = ((prev && prev.seen) || []).slice(-100);
    src().libraryRandom(Object.assign({ section, not: seen.join(',') }, query || {})).then((it) => {
      if (!it) { UI.toast(tr('media.surpriseNone')); return; }
      const pick = { section, query, seen: seen.concat(it.id) };
      if (prev && detail.isPick()) {
        detail.setPick(pick);
        detail.show(it.kind, it);
      } else {
        detail.open(it.kind, it, { pick });
      }
    }, (err) => UI.toast(err.message, 4000)).then(() => { picking = false; });
  }

  // --- Continue watching (from a shelf or the home screen) ----------------------------------------

  function resume(p, opts) {
    opts = opts || {};
    if (!p) return;
    if (p.kind === 'episode' && p.seriesId) {
      detail.open('series', { id: p.seriesId, title: p.seriesTitle, poster: p.poster, backdrop: p.backdrop }, opts).then((full) => {
        if (!full) return;
        let ep = null;
        full.seasons.forEach((s) => s.episodes.forEach((e) => { if (String(e.id) === String(p.id)) ep = e; }));
        if (!ep) { UI.toast(tr('media.episodeGone')); return; }
        const all = [];
        full.seasons.forEach((s) => s.episodes.forEach((e) => all.push(e)));
        const i = all.indexOf(ep);
        IPTV.playback.play(episodeMedia(full, ep), {
          start: p.position,
          next: all[i + 1] ? () => episodeMedia(full, all[i + 1]) : null
        });
      });
      return;
    }
    detail.open('vod', { id: p.id, title: p.title, poster: p.poster, backdrop: p.backdrop }, opts).then((full) => {
      if (!full) return;
      IPTV.playback.play({
        id: full.id, kind: 'vod', url: full.url, title: full.title, poster: full.poster, backdrop: full.backdrop, duration: full.duration, kids: full.kids
      }, { start: p.position });
    });
  }

  browser('movies');
  browser('series');
  browser('kids');

  IPTV.media = {
    openDetail: detail.open,
    closeDetail: detail.close,
    resume,
    surprise,
    posterHtml,
    posterMenu,
    toggleFavorite,
    kindOf,
    genreName
  };
})(window);
