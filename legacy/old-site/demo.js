/* VoterChain walkthrough.
 * A small, in-page model of the protocol. SHA-256 stands in for Pedersen and
 * membership is checked in the open; no zero-knowledge proof is generated here.
 * SHA-256 is implemented inline so the page works without a secure context.
 */
(function () {
  'use strict';

  // ── SHA-256 (sync, bytes in, bytes out) ───────────────────────────────────
  var K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);

  function sha256(msg) {
    var h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    var len = msg.length, total = ((len + 9 + 63) >> 6) << 6;
    var buf = new Uint8Array(total); buf.set(msg); buf[len] = 0x80;
    var dv = new DataView(buf.buffer);
    dv.setUint32(total - 8, Math.floor(len / 0x20000000)); dv.setUint32(total - 4, (len << 3) >>> 0);
    var w = new Uint32Array(64);
    for (var o = 0; o < total; o += 64) {
      var i;
      for (i = 0; i < 16; i++) w[i] = dv.getUint32(o + i * 4);
      for (i = 16; i < 64; i++) {
        var a = w[i - 15], b = w[i - 2];
        var s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
        var s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      var A = h[0], B = h[1], C = h[2], D = h[3], E = h[4], F = h[5], G = h[6], H = h[7];
      for (i = 0; i < 64; i++) {
        var S1 = ((E >>> 6) | (E << 26)) ^ ((E >>> 11) | (E << 21)) ^ ((E >>> 25) | (E << 7));
        var t1 = (H + S1 + ((E & F) ^ (~E & G)) + K[i] + w[i]) | 0;
        var S0 = ((A >>> 2) | (A << 30)) ^ ((A >>> 13) | (A << 19)) ^ ((A >>> 22) | (A << 10));
        var t2 = (S0 + ((A & B) ^ (A & C) ^ (B & C))) | 0;
        H = G; G = F; F = E; E = (D + t1) | 0; D = C; C = B; B = A; A = (t1 + t2) | 0;
      }
      h[0] += A; h[1] += B; h[2] += C; h[3] += D; h[4] += E; h[5] += F; h[6] += G; h[7] += H;
    }
    var out = new Uint8Array(32), odv = new DataView(out.buffer);
    for (var j = 0; j < 8; j++) odv.setUint32(j * 4, h[j]);
    return out;
  }

  function cat() {
    var n = 0, i;
    for (i = 0; i < arguments.length; i++) n += arguments[i].length;
    var out = new Uint8Array(n), o = 0;
    for (i = 0; i < arguments.length; i++) { out.set(arguments[i], o); o += arguments[i].length; }
    return out;
  }
  function H() { return sha256(cat.apply(null, arguments)); }
  function hex(b) { var s = ''; for (var i = 0; i < b.length; i++) s += (b[i] < 16 ? '0' : '') + b[i].toString(16); return s; }
  function short(b) { var s = hex(b); return '0x' + s.slice(0, 6) + '…' + s.slice(-4); }
  function eq(a, b) { return hex(a) === hex(b); }
  function rand32() { var b = new Uint8Array(32); crypto.getRandomValues(b); return b; }
  function u32(n) { return new Uint8Array([n >>> 24, n >>> 16 & 255, n >>> 8 & 255, n & 255]); }

  // ── Model (mirrors the real server's rules at toy scale) ──────────────────
  var DEPTH = 3, SIZE = 8, BLOCK_SIZE = 3;
  var ZERO = new Uint8Array(32);
  var NAMES = ['Ada', 'Ben', 'Chidi', 'Dara', 'Emre', 'Fen'];
  var OPTIONS = ['Yes', 'No'];
  var S; // state

  function buildTree(leaves) {
    var levels = [leaves.slice()];
    for (var d = 0; d < DEPTH; d++) {
      var cur = levels[d], next = [];
      for (var i = 0; i < cur.length; i += 2) next.push(H(cur[i], cur[i + 1]));
      levels.push(next);
    }
    return levels;
  }
  function pathFor(levels, idx) {
    var p = [];
    for (var d = 0; d < DEPTH; d++) { p.push(levels[d][idx ^ 1]); idx >>= 1; }
    return p;
  }
  function rootFrom(leaf, idx, path) {
    var cur = leaf;
    for (var d = 0; d < DEPTH; d++) {
      cur = (idx % 2 === 0) ? H(cur, path[d]) : H(path[d], cur);
      idx = Math.floor(idx / 2);
    }
    return cur;
  }
  function blockHash(b) {
    var parts = [u32(b.index), b.prev];
    b.votes.forEach(function (v) { parts.push(v.nullifier, u32(v.choice)); });
    return H.apply(null, parts);
  }

  function init() {
    var electionId = rand32();
    var voters = NAMES.map(function (name, i) {
      var secret = rand32();
      return { name: name, secret: secret, commitment: H(secret), leaf: i, onRoll: true, voted: false };
    });
    var m = rand32();
    voters.push({ name: 'Mallory', secret: m, commitment: H(m), leaf: 6, onRoll: false, voted: false });
    var leaves = [];
    for (var i = 0; i < SIZE; i++) leaves.push(i < NAMES.length ? voters[i].commitment : ZERO);
    var levels = buildTree(leaves);
    var genesis = { index: 0, prev: ZERO, votes: [] };
    genesis.hash = blockHash(genesis);
    S = { electionId: electionId, voters: voters, levels: levels, root: levels[DEPTH][0],
          nullifiers: {}, pending: [], chain: [genesis], closed: false, sel: 0, tampered: false };
  }

  // What the voter's device assembles. In the real system the leaf, index and
  // path are private inputs to the proof and are never sent.
  function makeBallot(v, choice) {
    return {
      nullifier: H(v.secret, S.electionId),
      choice: choice,
      root: S.root,
      witness: { leaf: v.commitment, index: v.leaf, path: pathFor(S.levels, v.leaf) }
    };
  }

  function serverAccept(b) {
    if (S.closed) return { ok: false, why: 'The poll is closed.' };
    // Stand-in for proof verification.
    if (!eq(rootFrom(b.witness.leaf, b.witness.index, b.witness.path), S.root))
      return { ok: false, why: 'Membership check failed: this commitment does not lead to the roll root ' + short(S.root) + '.' };
    var n = hex(b.nullifier);
    if (S.nullifiers[n]) return { ok: false, why: 'Nullifier ' + short(b.nullifier) + ' has already been used. Duplicate ballot refused.' };
    S.nullifiers[n] = true;
    S.pending.push({ nullifier: b.nullifier, choice: b.choice });
    var sealed = false;
    if (Object.keys(S.nullifiers).length % BLOCK_SIZE === 0) { seal(); sealed = true; }
    return { ok: true, sealed: sealed };
  }
  function seal() {
    if (!S.pending.length) return;
    var prev = S.chain[S.chain.length - 1];
    var b = { index: S.chain.length, prev: prev.hash, votes: S.pending };
    b.hash = blockHash(b);
    S.chain.push(b); S.pending = [];
  }
  function verifyChain() {
    for (var i = 1; i < S.chain.length; i++) {
      var b = S.chain[i];
      if (!eq(b.prev, S.chain[i - 1].hash) || !eq(b.hash, blockHash(b))) return i;
    }
    return -1;
  }

  // ── View ──────────────────────────────────────────────────────────────────
  var $ = function (id) { return document.getElementById(id); };
  var el = function (tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  var NS = 'http://www.w3.org/2000/svg';
  var svg = function (tag, attrs) { var e = document.createElementNS(NS, tag); for (var k in attrs) e.setAttribute(k, attrs[k]); return e; };

  function renderVoters() {
    var box = $('voters'); box.textContent = '';
    S.voters.forEach(function (v, i) {
      var label = el('label', 'chip' + (v.onRoll ? '' : ' chip--out') + (v.voted ? ' chip--voted' : ''));
      var input = el('input'); input.type = 'radio'; input.name = 'voter'; input.value = String(i); input.checked = i === S.sel;
      input.addEventListener('change', function () { S.sel = i; renderDevice(); renderTree(); });
      var span = el('span', null, v.name);
      if (!v.onRoll) span.appendChild(el('small', null, 'not on roll'));
      label.appendChild(input); label.appendChild(span); box.appendChild(label);
    });
  }

  function renderDevice() {
    var v = S.voters[S.sel];
    $('d-secret').textContent = short(v.secret) + '  (never sent)';
    $('d-commit').textContent = short(v.commitment) + (v.onRoll ? '  (leaf ' + v.leaf + ' on the roll)' : '  (not on the roll)');
    $('d-null').textContent = short(H(v.secret, S.electionId));
  }

  function renderTree() {
    var t = $('tree');
    while (t.lastChild && t.lastChild.nodeName !== 'title') t.removeChild(t.lastChild);
    var v = S.voters[S.sel];
    var W = 400, ys = [158, 112, 66, 20];
    var x = function (d, i) { var n = SIZE >> d; return (W / n) * (i + 0.5); };
    var onPath = {}, sibs = {};
    if (v.onRoll) {
      var idx = v.leaf;
      for (var d = 0; d <= DEPTH; d++) { onPath[d + ':' + idx] = true; if (d < DEPTH) sibs[d + ':' + (idx ^ 1)] = true; idx >>= 1; }
    }
    var d2, i;
    for (d2 = 0; d2 < DEPTH; d2++) for (i = 0; i < (SIZE >> d2); i++) {
      var hot = onPath[d2 + ':' + i];
      t.appendChild(svg('line', { x1: x(d2, i), y1: ys[d2], x2: x(d2 + 1, i >> 1), y2: ys[d2 + 1], 'class': hot ? 'on' : '' }));
    }
    for (d2 = 0; d2 <= DEPTH; d2++) for (i = 0; i < (SIZE >> d2); i++) {
      var key = d2 + ':' + i, cls = 'node';
      if (d2 === DEPTH) cls += ' root';
      else if (onPath[key]) cls += ' path';
      else if (sibs[key]) cls += ' sib';
      else if (d2 === 0 && i >= NAMES.length) cls += ' empty';
      if (d2 === 0) t.appendChild(svg('rect', { x: x(0, i) - 9, y: ys[0] - 9, width: 18, height: 18, 'class': cls }));
      else t.appendChild(svg('circle', { cx: x(d2, i), cy: ys[d2], r: d2 === DEPTH ? 10 : 7.5, 'class': cls }));
    }
    for (i = 0; i < SIZE; i++) {
      var tx = svg('text', { x: x(0, i), y: 184, 'class': 'lbl' });
      tx.textContent = i < NAMES.length ? NAMES[i] : 'empty';
      t.appendChild(tx);
    }
    var rt = svg('text', { x: x(DEPTH, 0) + 52, y: ys[DEPTH] + 4 }); rt.textContent = short(S.root); t.appendChild(rt);
  }

  function renderServer() {
    var counts = [0, 0], sealed = 0;
    S.chain.forEach(function (b) { b.votes.forEach(function (v) { counts[v.choice]++; sealed++; }); });
    var max = Math.max(1, counts[0], counts[1], 3);
    for (var c = 0; c < 2; c++) { $('t-' + c).textContent = counts[c]; $('bar-' + c).style.width = (counts[c] / max * 100) + '%'; }
    $('t-note').textContent = 'Counts sealed blocks only. ' + S.pending.length + ' pending.' + (S.closed ? ' Poll closed.' : '');

    var bad = verifyChain();
    var chip = $('chainok');
    chip.textContent = bad < 0 ? 'chain valid' : 'chain broken at block ' + bad;
    chip.className = 'chainok' + (bad < 0 ? '' : ' bad');

    var list = $('blocks'); list.textContent = '';
    S.chain.forEach(function (b, i) {
      var li = el('li', 'block' + (i === bad ? ' broken' : ''));
      var top = el('div', 'block__top');
      var name = el('b', null, i === 0 ? 'Block 0 (genesis)' : 'Block ' + i);
      top.appendChild(name);
      top.appendChild(el('span', null, 'hash ' + short(b.hash)));
      li.appendChild(top);
      if (i > 0) {
        li.appendChild(el('div', 'block__top', 'prev ' + short(b.prev)));
        var ul = el('ul');
        b.votes.forEach(function (v) {
          var row = el('li', v.tampered ? 'tampered' : null);
          row.appendChild(el('span', null, 'nullifier ' + short(v.nullifier)));
          row.appendChild(el('span', null, OPTIONS[v.choice] + (v.tampered ? ' (edited)' : '')));
          ul.appendChild(row);
        });
        li.appendChild(ul);
        if (i === bad) li.appendChild(el('div', 'why', 'Stored hash no longer matches contents: recomputed ' + short(blockHash(b)) + '.'));
      }
      list.appendChild(li);
    });
    if (S.pending.length) {
      var p = el('li', 'block pending');
      p.appendChild(el('div', 'block__top', 'Pending: ' + S.pending.length + ' of ' + BLOCK_SIZE + ' before the next block is sealed'));
      var pul = el('ul');
      S.pending.forEach(function (v) {
        var row = el('li');
        row.appendChild(el('span', null, 'nullifier ' + short(v.nullifier)));
        row.appendChild(el('span', null, OPTIONS[v.choice]));
        pul.appendChild(row);
      });
      p.appendChild(pul); list.appendChild(p);
    }
    $('cast').disabled = S.closed;
    $('close').disabled = S.closed;
    $('tamper').disabled = S.chain.length < 2 || S.tampered;
  }

  function say(kind, head, body) {
    var o = $('verdict'); o.className = 'out ' + kind; o.textContent = '';
    o.appendChild(el('b', null, head)); o.appendChild(document.createTextNode(body));
  }

  function renderAll() { renderVoters(); renderDevice(); renderTree(); renderServer(); }

  // ── Actions ───────────────────────────────────────────────────────────────
  function cast() {
    var v = S.voters[S.sel];
    var choice = Number(document.querySelector('input[name="choice"]:checked').value);
    var res = serverAccept(makeBallot(v, choice));
    if (res.ok) {
      v.voted = true;
      say('ok', 'Ballot accepted',
        'Received root, nullifier ' + short(H(v.secret, S.electionId)) + ', choice "' + OPTIONS[choice] + '". ' +
        'No name, no leaf, no secret. ' + (res.sealed ? 'Third ballot in: block sealed.' : 'Held as pending until the block fills.'));
    } else {
      say('bad', 'Ballot refused', res.why);
    }
    renderVoters(); renderServer();
  }
  function closePoll() {
    seal(); S.closed = true;
    say('ok', 'Poll closed', 'Remaining pending ballots were sealed into a final block. No more ballots are accepted.');
    renderServer();
  }
  function tamper() {
    var b = S.chain[1]; if (!b) return;
    var v = b.votes[0]; v.choice = v.choice ? 0 : 1; v.tampered = true; S.tampered = true;
    say('bad', 'Ledger edited', 'Someone flipped the first ballot in block 1 without recomputing its hash. Verification now fails at that block.');
    renderServer();
  }
  function reset() {
    init();
    var o = $('verdict'); o.className = 'out'; o.textContent = 'New poll, new secrets. Pick a voter and cast a ballot.';
    document.querySelector('input[name="choice"][value="0"]').checked = true;
    renderAll();
  }

  function start() {
    if (!$('demo-root')) return;
    init(); renderAll();
    $('cast').addEventListener('click', cast);
    $('close').addEventListener('click', closePoll);
    $('tamper').addEventListener('click', tamper);
    $('reset').addEventListener('click', reset);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();

  // Exposed for tests only.
  window.__vc = { sha256: sha256, hex: hex };
})();
