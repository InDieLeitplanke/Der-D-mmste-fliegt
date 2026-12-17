// Der Dümmste fliegt – Server ohne externe Pakete (nur Node.js nötig)
// Start: node server.js   ->  http://localhost:3000
const http = require('http'), fs = require('fs'), path = require('path');
const PORT = process.env.PORT || 3000;
const clients = new Map(); // id -> Antwort-Stream

let S;
function reset() {
  S = { phase: 'lobby', hostId: null, players: [], pool: [], round: 0, per: 2, ptr: -1, order: [],
        cur: null, jokerTaken: false, votes: {}, runoff: null, hostPick: false, log: '', final: null, winner: null };
}
reset();

const P = id => S.players.find(p => p.id === id);
const alive = () => S.players.filter(p => p.hearts > 0);
function draw() {
  if (!S.pool.length) return { q: '(Keine Fragen mehr im Topf!)', a: '-' };
  return S.pool.splice(Math.floor(Math.random() * S.pool.length), 1)[0];
}

// ---------- Runden ----------
function startRound() {
  const al = alive();
  if (al.length <= 1) { S.phase = 'end'; S.winner = al[0] ? al[0].name : null; return; }
  if (al.length === 2) return startFinal(al);
  S.round++;
  S.per = al.length === 3 ? 3 : 2;
  S.order = al.map(p => p.id);
  S.ptr = -1; S.jokerTaken = false;
  al.forEach(p => p.circles = []);
  S.phase = 'question';
  nextTurn();
}
// Nächster Spieler in der Reihe, der noch Fragen offen hat (volle werden übersprungen)
function nextTurn() {
  const n = S.order.length;
  for (let k = 1; k <= n; k++) {
    const i = (S.ptr + k) % n, p = P(S.order[i]);
    if (p && p.circles.length < S.per) { S.ptr = i; S.cur = { pid: p.id, ...draw(), joker: false }; return; }
  }
  startVoting();
}

// ---------- Voting ----------
const targets = () => S.runoff || alive().filter(p => p.circles.some(c => !c.ok)).map(p => p.id);
const voters = () => [S.hostId, ...alive().map(p => p.id)].filter(Boolean);
const eligibleVoters = () => voters().filter(v => targets().some(t => t !== v));
function startVoting() {
  S.cur = null; S.votes = {}; S.runoff = null; S.hostPick = false;
  if (!targets().length) { S.log = 'Alle hatten alles richtig – keine Abstimmung diese Runde.'; return startRound(); }
  S.phase = 'voting';
}
function tally() {
  const cnt = {}; Object.values(S.votes).forEach(t => cnt[t] = (cnt[t] || 0) + 1);
  const t = targets(); const max = Math.max(0, ...t.map(x => cnt[x] || 0));
  const top = t.filter(x => (cnt[x] || 0) === max);
  if (top.length === 1) return hit(top[0]);
  if (!S.runoff) { S.runoff = top; S.votes = {}; S.log = 'Gleichstand – Stichwahl!'; }
  else { S.runoff = top; S.hostPick = true; S.log = 'Wieder Gleichstand – der Host entscheidet.'; }
}
function hit(id) {
  const p = P(id); p.hearts--;
  S.log = p.hearts <= 0 ? `💀 ${p.name} verliert das letzte Herz und fliegt!` : `💔 ${p.name} verliert ein Herz.`;
  startRound();
}

// ---------- Finale ----------
function startFinal(al) {
  S.phase = 'final'; S.cur = null;
  S.final = { ids: al.map(p => p.id), idx: 0, cur: draw(), ans: {}, ok: {}, score: {}, hist: [] };
  al.forEach(p => S.final.score[p.id] = 0);
  S.log = '🔥 FINALE! 10 Fragen, wer mehr richtig hat, gewinnt.';
}
function finalNext() {
  const F = S.final;
  F.ids.forEach(id => { if (F.ok[id]) F.score[id]++; });
  F.hist.push({ q: F.cur.q, a: F.cur.a, ans: { ...F.ans }, ok: { ...F.ok } });
  const [a, b] = F.ids;
  if (F.idx + 1 >= 10) {
    if (F.score[a] !== F.score[b]) { S.phase = 'end'; S.winner = P(F.score[a] > F.score[b] ? a : b).name; return; }
    S.log = '⚡ Gleichstand – Matchball!';
  }
  F.idx++; F.cur = draw(); F.ans = {}; F.ok = {};
}

// ---------- Aktionen ----------
function act(m) {
  const id = m.id, host = id === S.hostId, me = P(id);
  switch (m.type) {
    case 'join':
      if (S.phase === 'lobby' && !me && !host && m.name) S.players.push({ id, name: String(m.name).slice(0, 20), hearts: 3, circles: [], jokerUsed: false });
      break;
    case 'host': if (!S.hostId && !me) S.hostId = id; break;
    case 'addq':
      if (!host) break;
      String(m.text || '').split('\n').map(l => l.trim()).filter(Boolean).forEach(l => {
        l = l.replace(/^\d+[.)]\s*/, '');
        const i = l.indexOf('|');
        S.pool.push(i < 0 ? { q: l, a: '(keine Antwort hinterlegt)' } : { q: l.slice(0, i).trim(), a: l.slice(i + 1).trim() });
      });
      break;
    case 'start': if (host && S.phase === 'lobby' && S.players.length >= 2) { S.log = ''; startRound(); } break;
    case 'judge':
      if (host && S.phase === 'question' && S.cur) {
        P(S.cur.pid).circles.push({ q: S.cur.q, a: S.cur.a, ok: !!m.ok, joker: S.cur.joker });
        nextTurn();
      }
      break;
    case 'skipq': if (host && S.cur) S.cur = { ...S.cur, ...draw() }; break;
    case 'joker': {
      const t = P(m.target);
      if (S.phase === 'question' && S.cur && S.cur.pid === id && !S.cur.joker && !S.jokerTaken && me && !me.jokerUsed &&
          t && t.id !== id && S.order.includes(t.id) && t.circles.length < S.per) {
        me.jokerUsed = true; S.jokerTaken = true;
        S.cur = { ...S.cur, pid: t.id, joker: true, from: me.name };
        S.log = `🃏 ${me.name} setzt den Joker ein und gibt die Frage an ${t.name}!`;
      }
      break;
    }
    case 'vote':
      if (S.phase === 'voting' && !S.hostPick && voters().includes(id) && m.target !== id && targets().includes(m.target)) {
        S.votes[id] = m.target;
        if (eligibleVoters().every(v => S.votes[v])) tally();
      }
      break;
    case 'endvote': if (host && S.phase === 'voting' && !S.hostPick) tally(); break;
    case 'pick': if (host && S.hostPick && targets().includes(m.target)) hit(m.target); break;
    // Korrekturen des Hosts
    case 'toggle': { const p = P(m.pid); if (host && p && p.circles[m.i]) p.circles[m.i].ok = !p.circles[m.i].ok; break; }
    case 'heart': { const p = P(m.pid); if (host && p) p.hearts = Math.max(0, Math.min(3, p.hearts + m.d)); break; }
    case 'jreset': { const p = P(m.pid); if (host && p) { p.jokerUsed = !p.jokerUsed; } break; }
    // Finale
    case 'fanswer': if (S.phase === 'final' && S.final.ids.includes(id) && S.final.ans[id] === undefined) S.final.ans[id] = String(m.text).slice(0, 200); break;
    case 'fjudge': if (host && S.phase === 'final' && S.final.ans[m.pid] !== undefined) S.final.ok[m.pid] = !!m.ok; break;
    case 'fscore': if (host && S.final && S.final.score[m.pid] !== undefined) S.final.score[m.pid] += m.d; break;
    case 'fskip': if (host && S.phase === 'final') { S.final.cur = draw(); S.final.ans = {}; S.final.ok = {}; } break;
    case 'fnext': if (host && S.phase === 'final' && S.final.ids.every(i => S.final.ok[i] !== undefined)) finalNext(); break;
    case 'restart':
      if (host) {
        S.players.forEach(p => { p.hearts = 3; p.circles = []; p.jokerUsed = false; });
        Object.assign(S, { phase: 'lobby', round: 0, cur: null, final: null, winner: null, log: '', votes: {}, runoff: null, hostPick: false });
      }
      break;
    case 'reset': if (host) reset(); break;
  }
}

// Was jeder sehen darf (Spieler sehen z.B. die Lösung nicht)
function view(id) {
  const host = id === S.hostId;
  const v = { ...S, pool: undefined, votes: undefined, poolCount: S.pool.length };
  if (S.cur && !host) v.cur = { ...S.cur, a: undefined };
  if (S.phase === 'voting') {
    const ev = eligibleVoters();
    v.targets = targets(); v.voters = voters(); v.voteCount = ev.filter(x => S.votes[x]).length;
    v.voterCount = ev.length; v.myVote = S.votes[id]; v.tally = {};
    Object.values(S.votes).forEach(t => v.tally[t] = (v.tally[t] || 0) + 1);
  }
  if (S.final && !host) {
    const F = S.final; v.final = { ...F, cur: { ...F.cur, a: undefined } };
    if (!F.ids.every(i => F.ans[i] !== undefined)) {
      v.final.ans = {}; for (const k in F.ans) v.final.ans[k] = k === id ? F.ans[k] : null;
    }
  }
  return v;
}
const send = id => { const r = clients.get(id); if (r) r.write('data: ' + JSON.stringify(view(id)) + '\n\n'); };
const broadcast = () => clients.forEach((_, id) => send(id));

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    const id = u.searchParams.get('id'); clients.set(id, res); send(id);
    req.on('close', () => { if (clients.get(id) === res) clients.delete(id); });
    return;
  }
  if (req.method === 'POST' && u.pathname === '/action') {
    let b = ''; req.on('data', c => b += c);
    req.on('end', () => { try { act(JSON.parse(b)); } catch (e) { console.error(e); } res.end('ok'); broadcast(); });
    return;
  }
  fs.readFile(path.join(__dirname, 'index.html'), (e, d) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(d);
  });
}).listen(PORT, () => console.log('Der Dümmste fliegt läuft auf http://localhost:' + PORT));
setInterval(() => clients.forEach(r => r.write(':\n\n')), 20000); // Verbindung wach halten
