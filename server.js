// Локальный сервер игры «Меломан». Запуск: node server.js
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { SONGS, ROUNDS } = require('./public/data.js');

const PUBLIC = path.join(__dirname, 'public');
const PORT = process.env.PORT || 3000;

// Слова, которые не делаем пропусками
const STOP = new Set(['когда', 'этого', 'этом', 'тебя', 'тебе', 'мне', 'нет', 'если', 'теперь', 'только',
  'всего', 'вот', 'уже', 'тут', 'там', 'ведь', 'потом', 'просто', 'ещё', 'этот', 'себе', 'себя',
  'который', 'которые', 'кто', 'меня', 'тобой', 'мной', 'будет', 'будешь']);

const rnd = (n) => Math.floor(Math.random() * n);
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// Разбор слова: знаки до, сама строка слова, знаки после
function splitChunk(chunk) {
  const m = chunk.match(/^([^A-Za-zА-Яа-яЁё]*)([A-Za-zА-Яа-яЁё'\-]+)(.*)$/);
  return m ? { pre: m[1], core: m[2], post: m[3] } : null;
}

// Случайные пропуски в тексте
function markBlanks(lines, count, startId) {
  const words = lines.map((l) => l.split(' ').filter(Boolean));
  const cands = [];
  words.forEach((ws, li) => ws.forEach((c, ci) => {
    if (ci === 0) return;
    const s = splitChunk(c);
    if (!s || s.core.length < 4 || STOP.has(s.core.toLowerCase())) return;
    cands.push([li, ci, s]);
  }));
  shuffle(cands);
  let id = startId;
  for (const [li, ci, s] of cands.slice(0, count)) {
    words[li][ci] = `${s.pre}[[${id}:${s.core}]]${s.post}`;
    id++;
  }
  return { lines: words.map((ws) => ws.join(' ')), nextId: id };
}

// Случайные подмены из списка песни
function applySwaps(lines, swaps, count) {
  const words = lines.map((l) => l.split(' ').filter(Boolean));
  const has = (w) => words.some((ws) => ws.some((c) => { const s = splitChunk(c); return s && s.core === w; }));
  const pool = shuffle(swaps.filter(([w]) => has(w)));
  let k = 0;
  for (const [w, f] of pool.slice(0, count)) {
    let done = false;
    for (const ws of words) {
      for (let ci = 0; ci < ws.length && !done; ci++) {
        const s = splitChunk(ws[ci]);
        if (s && s.core === w) { ws[ci] = `${s.pre}[[sw${k}:${w}|${f}]]${s.post}`; done = true; }
      }
      if (done) break;
    }
    k++;
  }
  return words.map((ws) => ws.join(' '));
}

// Готовый текст для показа: пропуски/подмены уже расставлены
function buildCurrent(songIdx, roundIdx) {
  const song = SONGS[songIdx];
  const round = ROUNDS[roundIdx];
  let verses;
  if (round.mode === 'swap') {
    verses = [{ singer: 0, lines: applySwaps(song.v1, song.swaps, round.swaps) }];
  } else if (round.mode === 'blank' || round.mode === 'shared') {
    verses = [{ singer: 0, lines: markBlanks(song.v1, round.blanks, 1).lines }];
  } else { // split: два игрока, у каждого свой куплет и свои пропуски
    const a = markBlanks(song.v1, round.blanks, 1);
    const b = markBlanks(song.v2, round.blanks, round.blanks + 1);
    verses = [{ singer: 0, lines: a.lines }, { singer: 1, lines: b.lines }];
  }
  return { title: song.title, artist: song.artist, duration: song.duration || 40, audio: song.audio || null, verses };
}

function blankIdsOf(lines) {
  const ids = [];
  for (const l of lines) for (const m of l.matchAll(/\[\[([^:\]]+):[^\]]+\]\]/g)) ids.push(m[1]);
  return ids;
}

function computeScores(s) {
  const players = [0, 0];
  let team = 0;
  if (!s.current) return { players, team };
  const round = ROUNDS[s.round - 1];
  if (round.mode === 'shared') {
    for (const id of blankIdsOf(s.current.verses[0].lines)) {
      if (s.marks[0][id] === true && s.marks[1][id] === true) team++;
    }
  } else {
    for (const v of s.current.verses) {
      for (const id of blankIdsOf(v.lines)) {
        if (s.marks[v.singer][id] === true) players[v.singer]++;
      }
    }
  }
  return { players, team };
}

const freshState = (round = 1) => ({
  round,
  options: [],        // индексы двух песен, которые предлагаем в этом раунде
  song: null,         // какой из двух выбрали (0 или 1)
  current: null,      // готовый текст выбранной песни
  singer: 0,
  revealed: false,
  tvHidden: false,
  startedAt: null,
  marks: { 0: {}, 1: {} },
  history: [],
});

let state = freshState();
const used = new Set(); // песни, которые уже звучали

// Две песни для раунда: сначала неиспользованные, когда все прошли — список начинается заново
function pickOptions() {
  let avail = SONGS.map((_, i) => i).filter((i) => !used.has(i));
  if (avail.length < 2) { used.clear(); avail = SONGS.map((_, i) => i); }
  return shuffle(avail).slice(0, 2);
}
state.options = pickOptions();

function apply(cmd) {
  switch (cmd.type) {
    case 'round':
      if (cmd.round >= 1 && cmd.round <= ROUNDS.length) {
        state = freshState(cmd.round);
        state.options = pickOptions();
      }
      break;
    case 'pick': {
      const idx = state.options[cmd.song];
      if (idx === undefined) break;
      state.song = cmd.song;
      state.current = buildCurrent(idx, state.round - 1);
      used.add(idx);
      state.startedAt = null;
      state.revealed = false;
      state.singer = 0;
      state.marks = { 0: {}, 1: {} };
      state.history = [];
      break;
    }
    case 'start':
      state.startedAt = Date.now();
      state.revealed = false;
      break;
    case 'stop':
      state.startedAt = null;
      break;
    case 'singer':
      state.singer = cmd.singer ? 1 : 0;
      break;
    case 'hide':
      state.tvHidden = !state.tvHidden;
      break;
    case 'reveal':
      state.revealed = true;
      break;
    case 'mark': {
      const { singer, id, value } = cmd;
      state.history.push({ singer, id, prev: state.marks[singer][id] });
      if (value === null || value === undefined) delete state.marks[singer][id];
      else state.marks[singer][id] = value;
      break;
    }
    case 'undo': {
      const h = state.history.pop();
      if (h) {
        if (h.prev === undefined) delete state.marks[h.singer][h.id];
        else state.marks[h.singer][h.id] = h.prev;
      }
      break;
    }
    default:
      break;
  }
}

const payload = () => {
  const { current, options, ...rest } = state;
  const round = ROUNDS[state.round - 1];
  const view = {
    roundTitle: round.title,
    roundTitles: ROUNDS.map((r) => r.title),
    mode: round.mode,
    options: options.map((i) => ({ title: SONGS[i].title, artist: SONGS[i].artist })),
    current,
  };
  return `data: ${JSON.stringify({ state: rest, view, scores: computeScores(state), serverNow: Date.now() })}\n\n`;
};

const clients = new Set();
function broadcast() {
  const msg = payload();
  for (const res of clients) res.write(msg);
}
setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25000);

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8' };
const ROUTES = {
  '/': 'host.html', '/host': 'host.html', '/host.html': 'host.html',
  '/tv': 'tv.html', '/tv.html': 'tv.html',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(payload());
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  if (url.pathname === '/api/cmd' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      try {
        apply(JSON.parse(body));
        broadcast();
        res.writeHead(204).end();
      } catch (e) {
        res.writeHead(400).end('bad request');
      }
    });
    return;
  }

  const file = ROUTES[url.pathname];
  if (!file) { res.writeHead(404).end('not found'); return; }
  fs.readFile(path.join(PUBLIC, file), (err, data) => {
    if (err) { res.writeHead(500).end('server error'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] }).end(data);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Меломан запущен на порту ${PORT}`);
});
