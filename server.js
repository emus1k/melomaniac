// Локальный сервер игры «Меломан». Запуск: node server.js
// ТВ открывает /tv, телефон ведущего — /host
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const ROUNDS = require('./public/data.js');

const PUBLIC = path.join(__dirname, 'public');
const PORT = process.env.PORT || 3000;

const freshState = (round = 1) => ({
  round,
  song: null,         // индекс выбранной песни (0 или 1), null — ещё не выбрана
  startedAt: null,    // время старта фонограммы (мс, по часам сервера), null — не играет
  singer: 0,          // для раунда 'shared': кто поёт сейчас (0 или 1)
  revealed: false,    // показаны ли правильные слова
  tvHidden: false,    // скрыт ли экран ТВ
  marks: { 0: {}, 1: {} },
  history: [],
});

let state = freshState();
const clients = new Set();

function blankIds(lines) {
  const ids = [];
  for (const line of lines) {
    for (const m of line.matchAll(/\[\[([^:\]]+):([^\]]+)\]\]/g)) ids.push(m[1]);
  }
  return ids;
}

function computeScores(s) {
  const players = [0, 0];
  let team = 0;
  if (s.song === null) return { players, team };
  const round = ROUNDS[s.round - 1];
  const song = round.songs[s.song];
  if (round.mode === 'shared') {
    for (const id of blankIds(song.verses[0].lines)) {
      if (s.marks[0][id] === true && s.marks[1][id] === true) team++;
    }
  } else {
    for (const v of song.verses) {
      for (const id of blankIds(v.lines)) {
        if (s.marks[v.singer][id] === true) players[v.singer]++;
      }
    }
  }
  return { players, team };
}

function apply(cmd) {
  switch (cmd.type) {
    case 'round':
      if (cmd.round >= 1 && cmd.round <= ROUNDS.length) state = freshState(cmd.round);
      break;
    case 'pick':
      if (cmd.song === 0 || cmd.song === 1) {
        state.song = cmd.song;
        state.startedAt = null;
        state.marks = { 0: {}, 1: {} };
        state.history = [];
        state.revealed = false;
        state.singer = 0;
      }
      break;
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

const payload = () =>
  `data: ${JSON.stringify({ state, scores: computeScores(state), serverNow: Date.now() })}\n\n`;

function broadcast() {
  const msg = payload();
  for (const res of clients) res.write(msg);
}

setInterval(() => {
  for (const res of clients) res.write(': ping\n\n');
}, 25000);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
};
const ROUTES = {
  '/': 'host.html',
  '/host': 'host.html',
  '/host.html': 'host.html',
  '/tv': 'tv.html',
  '/tv.html': 'tv.html',
  '/data.js': 'data.js',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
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
  if (!file) {
    res.writeHead(404).end('not found');
    return;
  }
  fs.readFile(path.join(PUBLIC, file), (err, data) => {
    if (err) {
      res.writeHead(500).end('server error');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] }).end(data);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Меломан запущен на порту ${PORT}`);
});
