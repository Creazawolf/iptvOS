/*
 * The grid: everything in a category, a genre or a collection, with sorting and filters.
 * Opened from "Show all" on a shelf and from the Browse tiles in Movies, Series and Kids (media.js).
 *
 *   IPTV.library.open({ title, query, kind, kids })
 *     query  what to show, as for the hub's /api/library/browse: { category, section, kind, genre, decade,
 *            collection, shelf }. Without the hub's library only { category } works (sorting, but no filters).
 *     kind   'vod' | 'series' for titles that do not say themselves
 *
 * Only the rows around the focus exist in the page, and the titles are fetched a page at a time –
 * a category can have thousands.
 */
(function (global) {
  'use strict';

  const IPTV = global.IPTV;
  const u = IPTV.u;
  const M = IPTV.media;

  const COLS = 8;
  const ROW_H = 386;       // .lib-row in media.css
  const PAGE = 64;         // eight rows
  const BEFORE = 1;        // rows kept above and below the focused one
  const AFTER = 3;

  const root = document.createElement('div');
  root.className = 'lib';
  root.hidden = true;
  root.innerHTML =
    '<header class="lib-head">' +
      '<h1 class="lib-title"></h1><span class="lib-count"></span>' +
      '<div class="lib-filters" data-nav-lock="left right"></div>' +
    '</header>' +
    '<div class="lib-view"><div class="lib-track"></div></div>' +
    '<div class="lib-state"></div>';
  const q = (sel) => root.querySelector(sel);
  const track = q('.lib-track');
  const nf = new Intl.NumberFormat(I18n.locale);

  const S = {
    open: false, token: 0, title: '', query: null, kind: 'vod', kids: false,
    sort: '', genre: 0, decade: 0, only: '',
    items: [], total: 0, pages: {}, genres: [], decades: [],
    index: 0, rows: {}, enter: false
  };

  const SORTS = [
    ['popular', tr('library.sort.popular')], ['added', tr('library.sort.added')], ['year', tr('library.sort.year')],
    ['rating', tr('library.sort.rating')], ['name', tr('library.sort.name')]
  ];

  // --- Fetching ------------------------------------------------------------------------------

  function fetchPage(n) {
    const offset = n * PAGE;
    if (IPTV.hasLibrary()) {
      const query = Object.assign({}, S.query, { offset, limit: PAGE, sort: S.sort });
      if (S.genre) query.genre = S.genre;
      if (S.decade) query.decade = S.decade;
      if (S.only) query.kind = S.only;
      return IPTV.source.libraryBrowse(query);
    }
    const list = S.kind === 'series' ? IPTV.source.seriesList : IPTV.source.vodList;
    const sort = S.sort === 'name' || S.sort === 'rating' ? S.sort : 'added';
    return list({ category: S.query.category, offset, limit: PAGE, sort });
  }

  function need(n) {
    if (n < 0 || S.pages[n] || (n > 0 && n * PAGE >= S.total)) return;
    S.pages[n] = 1;
    const token = S.token;
    fetchPage(n).then((r) => {
      if (token !== S.token) return;
      const items = (r && r.items) || [];
      if (n === 0) {
        S.total = r && r.total != null ? r.total : items.length;
        S.genres = (r && r.genres) || [];
        S.decades = (r && r.decades) || [];
        q('.lib-count').textContent = nf.format(S.total);
        state(S.total ? null : 'empty');
        track.style.height = Math.ceil(S.total / COLS) * ROW_H + 'px';
        filters();
      }
      items.forEach((it, i) => { S.items[n * PAGE + i] = it; });
      // Rows that were waiting for these titles.
      Object.keys(S.rows).forEach((k) => {
        const first = +k * COLS;
        if (first < (n + 1) * PAGE && first + COLS > n * PAGE) fillRow(+k);
      });
      if (n === 0) {
        draw();
        // After a change of filter the focus stays on the filters.
        const cur = Nav.current();
        if (S.total && root.contains(cur) && (S.enter || !cur.closest('.lib-filters'))) focusItem(0);
        S.enter = false;
      }
    }, (err) => {
      if (token !== S.token) return;
      delete S.pages[n];
      if (n === 0) state('error', err.message);
    });
  }

  function reload() {
    S.token++;
    S.items = [];
    S.pages = {};
    S.total = 0;
    S.index = 0;
    S.rows = {};
    track.innerHTML = '';
    scroll(true);
    state('loading');
    need(0);
  }

  // --- Drawing ---------------------------------------------------------------------------------

  const SKELETON = '<span class="poster is-skeleton"><span class="poster-face"></span></span>';

  function fillRow(r) {
    const el = S.rows[r];
    if (!el) return;
    const inside = Nav.current() && el.contains(Nav.current());
    let h = '';
    for (let i = r * COLS; i < Math.min(S.total, (r + 1) * COLS); i++) {
      h += S.items[i] ? M.posterHtml(S.items[i], S.kind, i) : SKELETON;
    }
    el.innerHTML = h;
    if (inside) focusItem(S.index);
  }

  function draw() {
    const cur = Math.floor(S.index / COLS);
    const last = Math.ceil(S.total / COLS) - 1;
    const from = Math.max(0, cur - BEFORE);
    const to = Math.min(last, cur + AFTER);
    Object.keys(S.rows).forEach((k) => {
      if (+k < from || +k > to) {
        S.rows[k].remove();
        delete S.rows[k];
      }
    });
    for (let r = from; r <= to; r++) {
      if (S.rows[r]) continue;
      const el = document.createElement('div');
      el.className = 'lib-row';
      el.style.transform = 'translate3d(0,' + r * ROW_H + 'px,0)';
      S.rows[r] = el;
      track.appendChild(el);
      fillRow(r);
    }
    need(Math.floor((to * COLS) / PAGE));
    need(Math.floor(((to + 3) * COLS) / PAGE));
  }

  function scroll(instant) {
    const y = Math.floor(S.index / COLS) * ROW_H;
    track.style.transition = instant ? 'none' : '';
    track.style.transform = 'translate3d(0,' + -y + 'px,0)';
    if (instant) void track.offsetHeight;
  }

  function state(kind, text) {
    const box = q('.lib-state');
    if (!kind) { box.innerHTML = ''; return; }
    box.innerHTML = kind === 'loading' ? '<div class="spinner"></div>'
      : kind === 'empty' ? '<p>' + tr('library.empty') + '</p>'
        : '<p>' + tr('media.loadFailedDetail', { error: u.esc(text || '') }) + '</p><button class="btn" data-focusable data-act="retry">' + tr('common.retry') + '</button>';
    const f = box.querySelector('[data-focusable]');
    if (f) Nav.focus(f, { force: true });
  }

  function filters() {
    const old = Nav.current() && Nav.current().closest('.lib-filters') ? Nav.current().getAttribute('data-f') : null;
    const pill = (f, label, on) => '<button class="pill lib-pill' + (on ? ' is-active' : '') + '" data-focusable data-f="' + f + '">' + u.esc(label) + '</button>';
    const sort = SORTS.find((x) => x[0] === S.sort);
    let h = pill('sort', tr('library.sortBy', { what: sort ? sort[1] : tr(S.query.shelf === 'recent' ? 'library.sort.added' : S.query.shelf && S.query.shelf !== 'popular' ? 'library.sort.suggested' : S.query.collection ? 'library.sort.order' : S.query.category ? 'library.sort.added' : 'library.sort.popular') }), !!S.sort);
    if (S.kids && !S.query.category && !S.query.collection) h += pill('only', S.only === 'vod' ? tr('library.onlyMovies') : S.only === 'series' ? tr('library.onlySeries') : tr('library.moviesAndSeries'), !!S.only);
    if (!S.query.collection) {
      if (!S.query.genre && (S.genre || S.genres.length > 1)) h += pill('genre', S.genre ? M.genreName(S.genre) : tr('library.allGenres'), !!S.genre);
      if (S.decade || S.decades.length > 1) h += pill('decade', S.decade ? decadeName(S.decade) : tr('library.allYears'), !!S.decade);
    }
    q('.lib-filters').innerHTML = h;
    if (old) {
      const f = q('[data-f="' + old + '"]') || q('.lib-pill');
      if (f) Nav.focus(f, { force: true });
    }
  }

  const decadeName = (d) => tr('library.decade', { from: d, to: Math.min(d + 9, new Date().getFullYear()) });

  function choose(f) {
    const set = (key) => (value) => () => { S[key] = value; reload(); };
    if (f === 'sort') {
      const list = IPTV.hasLibrary() ? SORTS : SORTS.filter((x) => x[0] !== 'popular' && x[0] !== 'year');
      UI.menu({
        title: tr('library.sortTitle'),
        items: list.map((x) => ({ label: x[1], selected: x[0] === S.sort, action: set('sort')(x[0]) }))
      });
    } else if (f === 'only') {
      UI.menu({
        title: tr('library.show'),
        items: [['', tr('library.moviesAndSeries')], ['vod', tr('library.onlyMovies')], ['series', tr('library.onlySeries')]]
          .map((x) => ({ label: x[1], selected: x[0] === S.only, action: set('only')(x[0]) }))
      });
    } else if (f === 'genre') {
      UI.menu({
        title: tr('library.genre'),
        grid: true,
        items: [{ label: tr('library.allGenres'), selected: !S.genre, action: set('genre')(0) }].concat(
          S.genres.filter((g) => M.genreName(g.id)).map((g) => ({ label: M.genreName(g.id), detail: nf.format(g.count), selected: g.id === S.genre, action: set('genre')(g.id) })))
      });
    } else if (f === 'decade') {
      UI.menu({
        title: tr('library.year'),
        grid: true,
        items: [{ label: tr('library.allYears'), selected: !S.decade, action: set('decade')(0) }].concat(
          S.decades.map((d) => ({ label: decadeName(d.id), detail: nf.format(d.count), selected: d.id === S.decade, action: set('decade')(d.id) })))
      });
    }
  }

  // --- Moving about ----------------------------------------------------------------------------

  function focusItem(i) {
    S.index = u.clamp(i, 0, Math.max(0, S.total - 1));
    scroll();
    draw();
    const el = track.querySelector('.poster[data-i="' + S.index + '"]');
    if (el) Nav.focus(el, { force: true });
    return !!el;
  }

  function onKey(name) {
    const cur = Nav.current();
    if (!cur || !root.contains(cur)) return false;
    const onPoster = track.contains(cur);
    if (cur.closest('.lib-filters')) {
      if (name === 'down') { if (S.total) focusItem(S.index); return true; }
      return name === 'up';
    }
    if (!onPoster) return false;
    const go = { left: S.index % COLS ? -1 : 0, right: S.index % COLS < COLS - 1 ? 1 : 0, up: -COLS, down: COLS, channelUp: -COLS * 3, channelDown: COLS * 3 }[name];
    if (go == null) {
      if (name === 'yellow') { M.toggleFavorite(S.kind, S.items[S.index]); mark(); return true; }
      return false;
    }
    if (!go) return true;
    if (name === 'up' && S.index < COLS) {
      const f = q('.lib-pill');
      if (f) Nav.focus(f, { force: true });
      return true;
    }
    let to = S.index + go;
    if (to < 0) to = S.index % COLS;
    if (to >= S.total) {
      // The last row may be shorter: go to its end.
      if (Math.floor(S.index / COLS) === Math.floor((S.total - 1) / COLS)) return true;
      to = S.total - 1;
    }
    // Titles that have not arrived yet: they are on their way, stay until they are here.
    if (!S.items[to]) { need(Math.floor(to / PAGE)); return true; }
    focusItem(to);
    return true;
  }

  // The stars, after a change.
  function mark() {
    track.querySelectorAll('.poster[data-i]').forEach((el) => {
      const it = S.items[+el.getAttribute('data-i')];
      if (it) el.classList.toggle('is-fav', IPTV.isMediaFavorite(M.kindOf(it, S.kind), it.id));
    });
  }

  root.addEventListener('nav:focus', (e) => {
    // With the pointer the focus can land on any title in view.
    const i = e.target.getAttribute('data-i');
    if (i != null && track.contains(e.target)) S.index = +i;
  });

  root.addEventListener('nav:activate', (e) => {
    const t = e.target;
    if (t.getAttribute('data-act') === 'retry') { reload(); return; }
    const f = t.getAttribute('data-f');
    if (f) { choose(f); return; }
    const it = S.items[+t.getAttribute('data-i')];
    if (it) M.openDetail(M.kindOf(it, S.kind), it);
  });

  root.addEventListener('nav:longpress', (e) => {
    const it = track.contains(e.target) && S.items[+e.target.getAttribute('data-i')];
    if (it) M.posterMenu(it, S.kind);
  });

  IPTV.onChange((reason) => { if (S.open && reason === 'mediaFavorites') mark(); });

  function open(opts) {
    Object.assign(S, {
      title: opts.title || '', query: opts.query || {}, kind: opts.kind === 'series' ? 'series' : 'vod', kids: !!opts.kids,
      sort: '', genre: 0, decade: 0, only: '', genres: [], decades: []
    });
    q('.lib-title').textContent = S.title;
    q('.lib-count').textContent = '';
    if (!S.open) {
      S.open = true;
      IPTV.ui.pushScreen({
        name: 'library',
        el: root,
        onKey,
        onClose() {
          S.open = false;
          S.token++;
          track.innerHTML = '';
          S.rows = {};
          S.items = [];
        },
        onResume: mark
      });
    }
    filters();
    const f = q('.lib-pill');
    if (f) Nav.focus(f, { force: true });
    S.enter = true; // the first title takes over the focus once it is there
    reload();
  }

  IPTV.library = { open, isOpen: () => S.open };
})(window);
