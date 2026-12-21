// ADAM // WALKIE (installable). Hosted on GitHub Pages, so the app opens anytime, even with the PC off.
// Talking still needs the PC: every call goes to the phone gateway through the tunnel, with the private key in an
// X-Walkie-Key header. The link and key live ONLY in this phone's storage (never in the code or the repo).
// Offline: messages wait in a local queue and send by themselves when ADAM is reachable again.
(function () {
  'use strict';
  var VERSION = '1.0.1';
  var $ = function (id) { return document.getElementById(id); };
  var body = document.body, feed = $('feed'), player = $('player');
  var K = { base: 'adam.base', key: 'adam.key', queue: 'adam.queue', feed: 'adam.feed', voice: 'walkie.voice', limits: 'adam.limits' };
  var base = localStorage.getItem(K.base) || '', key = localStorage.getItem(K.key) || '';
  var voiceOn = localStorage.getItem(K.voice) !== 'off';
  var online = null, busy = false, waiting = false, since = 0, cur = null, curText = '', ops = {}, pollT = null;
  window.walkie = { state: function () { return { online: online, busy: busy, waiting: waiting, queue: queue().length, base: base, version: VERSION }; } };

  // ---------- look ----------
  (function ticks() {
    var g = document.querySelector('.ticks'), s = '';
    for (var i = 0; i < 60; i++) {
      var a = i * Math.PI / 30, r1 = 98, r2 = i % 5 ? 101 : 105;
      s += '<line x1="' + (100 + r1 * Math.cos(a)).toFixed(1) + '" y1="' + (100 + r1 * Math.sin(a)).toFixed(1) +
        '" x2="' + (100 + r2 * Math.cos(a)).toFixed(1) + '" y2="' + (100 + r2 * Math.sin(a)).toFixed(1) + '"/>';
    }
    g.innerHTML = s;
  })();
  function mode(m, label, cap) {
    body.classList.remove('listen', 'think', 'speak');
    if (m) body.classList.add(m);
    $('state').textContent = label;
    if (cap != null) $('caption').textContent = cap;
  }
  function idle(cap) { mode('', 'HOLD TO TALK', cap == null ? 'Hold the ring and talk, or type below.' : cap); }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function scrollEnd() { feed.scrollTop = feed.scrollHeight; }
  function add(kind, html, keep) {
    var d = document.createElement('div');
    d.className = 'msg ' + kind; d.innerHTML = html;
    feed.appendChild(d); scrollEnd();
    if (keep !== false) saveFeed();
    return d;
  }
  // only the last 30 bubbles are kept on the phone (no big conversation reload)
  function saveFeed() {
    var list = Array.prototype.slice.call(feed.children, -30).map(function (d) { return { c: d.className, h: d.innerHTML }; });
    try { localStorage.setItem(K.feed, JSON.stringify(list)); } catch (e) { /* fine */ }
  }
  try { (JSON.parse(localStorage.getItem(K.feed)) || []).forEach(function (m) { var d = document.createElement('div'); d.className = m.c; d.innerHTML = m.h; feed.appendChild(d); }); } catch (e) { /* fine */ }
  scrollEnd();
  function setVoiceBtn() { $('voiceBtn').textContent = voiceOn ? 'Voice on' : 'Voice off'; $('voiceBtn').setAttribute('aria-pressed', String(voiceOn)); }
  setVoiceBtn();
  function link(state, txt) { $('link').className = 'link ' + state; $('linkTxt').textContent = txt; }
  function banner(t) { var b = $('banner'); b.hidden = !t; b.textContent = t || ''; }

  // ---------- the link to the PC ----------
  function api(p, opts) {
    if (!base || !key) return Promise.reject(new Error('setup'));
    opts = opts || {};
    var h = opts.headers || {}; h['X-Walkie-Key'] = key;
    var ctl = window.AbortController ? new AbortController() : null;
    var tm = setTimeout(function () { if (ctl) ctl.abort(); }, opts.timeout || 12000);
    return fetch(base + '/walkie/api' + p, { method: opts.method || 'GET', headers: h, body: opts.body, cache: 'no-store', signal: ctl && ctl.signal })
      .then(function (r) { clearTimeout(tm); if (r.status === 401) throw new Error('key'); if (r.status >= 500 && r.status !== 503) throw new Error('down'); return r; },
        function (e) { clearTimeout(tm); throw new Error('down'); });
  }
  function setOnline(on, why) {
    var was = online;
    online = on;
    if (on) { link('on', 'ADAM ONLINE'); banner(queue().length ? 'Back online. Sending ' + queue().length + ' queued message(s)...' : ''); if (!was) flush(); }
    else if (why === 'key') { link('bad', 'KEY REFUSED'); banner('The PC refused this key. Tap the gear and paste your phone HQ link again.'); }
    else if (why === 'setup') { link('bad', 'NOT LINKED'); banner('Tap the gear and paste your phone HQ link to connect.'); }
    else { link('bad', 'ADAM OFFLINE'); banner('ADAM offline (PC or tunnel unreachable).' + (queue().length ? ' ' + queue().length + ' message(s) queued; they send by themselves when it\'s back.' : ' Messages you send will be queued.')); }
  }
  function status() {
    return api('/status').then(function (r) { return r.json(); }).then(function (s) {
      busy = !!s.busy;
      if (!since) since = s.now;                     // never replay old history: only events from now on
      setOnline(true);
      showLimits(s);
      try { localStorage.setItem(K.limits, JSON.stringify(s)); } catch (e) { /* fine */ }
      return s;
    }).catch(function (e) {
      setOnline(false, e.message);
      try { showLimits(JSON.parse(localStorage.getItem(K.limits)), true); } catch (x) { showLimits(null); }
    });
  }
  // ---------- limits (from the account's own usage report; no model call) ----------
  function ago(ms) { var m = Math.round(ms / 60000); return m < 1 ? 'now' : m < 60 ? m + 'm ago' : Math.round(m / 60) + 'h ago'; }
  function oneLimit(el, w, now) {
    var em = el.querySelector('em'), bar = el.querySelector('b');
    el.classList.remove('warn', 'bad');
    if (!w || w.utilization == null) { em.textContent = 'unknown'; bar.style.width = '0'; return; }
    var pct = Math.round(w.utilization * 100);
    if (w.resetsAt && w.resetsAt * 1000 < now) { em.textContent = 'reset since (was ' + pct + '%)'; bar.style.width = '0'; return; }
    em.textContent = pct + '%' + (w.resetsAt ? ' · resets ' + new Date(w.resetsAt * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');
    bar.style.width = Math.min(100, pct) + '%';
    if (pct >= 90) el.classList.add('bad'); else if (pct >= 70) el.classList.add('warn');
  }
  function showLimits(s, stale) {
    var L = s && s.limits, now = Date.now();
    oneLimit($('lim5'), L && L.five_hour, now);
    oneLimit($('limW'), L && (L.seven_day || L.seven_day_opus), now);
    $('limAge').textContent = s && s.limitsAt ? (stale ? 'last known, ' : 'as of ') + ago(now - s.limitsAt) : '';
  }

  // ---------- events (polling; only while a reply is on its way) ----------
  function poll() {
    clearTimeout(pollT);
    if (!waiting) return;
    api('/poll?since=' + since, { timeout: 15000 }).then(function (r) { return r.json(); }).then(function (j) {
      (j.events || []).forEach(function (ev) { since = Math.max(since, ev.t); onEvent(ev); });
      busy = !!j.busy;
      if (waiting) pollT = setTimeout(poll, 900);
    }).catch(function () { setOnline(false); pollT = setTimeout(poll, 4000); });
  }
  function bubble() { cur = add('ai', '<b class="who">ADAM</b><span class="t"></span><div class="ops"></div>', false); curText = ''; }
  function onEvent(ev) {
    var d = ev.data || {};
    switch (ev.type) {
      case 'msg_start': if (!cur) bubble(); mode('think', 'THINKING', ''); break;
      case 'delta': if (!cur) bubble(); curText += d.text; cur.querySelector('.t').textContent = curText; scrollEnd(); break;
      case 'tool_start':
        if (!cur) bubble();
        var s = document.createElement('span'); s.textContent = friendly(d.name); cur.querySelector('.ops').appendChild(s); ops[d.id] = s;
        mode('think', 'WORKING', 'Using ' + friendly(d.name).toLowerCase() + '...'); break;
      case 'tool_done': if (ops[d.id]) ops[d.id].className = 'done'; break;
      case 'error': add('err', esc(d.message || 'Something went wrong.')); break;
      case 'done':
        waiting = false; busy = false; $('stopBtn').hidden = true;
        var said = curText; cur = null; saveFeed();
        if (voiceOn && said.trim()) speak(said); else idle();
        status().then(function () { setTimeout(flush, 300); });   // fresh limits, then any queued message
        break;
    }
  }
  function friendly(n) {
    return ({ Bash: 'Terminal', PowerShell: 'Terminal', Read: 'Reading', Write: 'Writing', Edit: 'Editing', Grep: 'Searching', Glob: 'Finding files',
      WebSearch: 'Web search', WebFetch: 'Reading web' })[n] || n || 'Tool';
  }

  // ---------- sending + offline queue ----------
  function queue() { try { return JSON.parse(localStorage.getItem(K.queue)) || []; } catch (e) { return []; } }
  function setQueue(q) { localStorage.setItem(K.queue, JSON.stringify(q)); }
  function send(text) {
    text = String(text || '').trim();
    if (!text) return;
    var me = add('me', esc(text));
    if (!online || waiting || busy) {
      var q = queue(); q.push({ text: text, at: Date.now() }); setQueue(q);
      me.innerHTML += '<span class="tag">' + (online ? 'QUEUED (ADAM busy)' : 'QUEUED') + '</span>'; saveFeed();
      if (!online) { banner('ADAM offline, message queued. It sends by itself when the link is back.'); mode('', 'QUEUED', 'ADAM offline, message queued.'); status(); }
      else mode('think', 'WORKING', 'ADAM is on the last one; this one is next.');
      return;
    }
    post(text, me);
  }
  function post(text, el) {
    waiting = true; $('stopBtn').hidden = false; cur = null;
    mode('think', 'SENT', 'Sending...');
    return api('/say', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: text }) }).then(function (r) {
      if (r.status === 409) throw new Error('busy');
      if (!r.ok) throw new Error('HTTP ' + r.status);
      mode('think', 'THINKING', '');
      poll();
      return true;
    }).catch(function (e) {
      waiting = false; $('stopBtn').hidden = true;
      var q = queue(); q.unshift({ text: text, at: Date.now() }); setQueue(q);
      if (el && el.innerHTML.indexOf('tag') < 0) { el.innerHTML += '<span class="tag">QUEUED</span>'; saveFeed(); }
      if (e.message === 'busy') { mode('think', 'WORKING', 'ADAM is busy; it goes next.'); setTimeout(flush, 5000); }
      else { setOnline(false, e.message); idle('ADAM offline, message queued.'); }
      return false;
    });
  }
  function flush() {
    if (!online || waiting || busy) return;
    var q = queue();
    if (!q.length) { banner(''); return; }
    var next = q.shift(); setQueue(q);
    banner(q.length ? q.length + ' more queued' : '');
    var tags = feed.querySelectorAll('.msg.me .tag');
    for (var i = 0; i < tags.length; i++) if (/QUEUED/.test(tags[i].textContent)) { tags[i].textContent = 'SENT'; break; }
    saveFeed();
    post(next.text, null);
  }

  $('typeForm').onsubmit = function (e) { e.preventDefault(); unlockAudio(); var v = $('typeIn').value; $('typeIn').value = ''; $('typeIn').blur(); send(v); };
  Array.prototype.forEach.call(document.querySelectorAll('#chips button'), function (b) { b.onclick = function () { unlockAudio(); send(b.getAttribute('data-say')); }; });
  $('stopBtn').onclick = function () { api('/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(function () {}); player.pause(); waiting = false; $('stopBtn').hidden = true; idle('Stopped.'); };
  $('voiceBtn').onclick = function () { voiceOn = !voiceOn; localStorage.setItem(K.voice, voiceOn ? 'on' : 'off'); setVoiceBtn(); if (!voiceOn) { player.pause(); if (body.classList.contains('speak')) idle(); } };

  // ---------- setup: paste the phone HQ link (https://x.trycloudflare.com/?k=KEY) ----------
  function openSetup() { $('setup').hidden = false; $('setLink').value = base ? base + '/?k=' + (key ? '•••••' : '') : ''; $('setInfo').textContent = 'App v' + VERSION + (base ? ' · linked to ' + base.replace(/^https:\/\//, '') : ''); }
  $('gear').onclick = openSetup;
  // morning brief lives on the PC (HQ); open it through the tunnel with the saved key (gateway sets its cookie, then drops ?k)
  $('briefBtn').onclick = function () {
    if (!base || !key) { openSetup(); $('setInfo').textContent = 'Paste your phone link first, then BRIEF works.'; return; }
    window.open(base + '/MORNING-BRIEF.html?k=' + encodeURIComponent(key), '_blank');
  };
  $('setClose').onclick = function () { $('setup').hidden = true; };
  $('setSave').onclick = function () {
    var v = $('setLink').value.trim(), u;
    try { u = new URL(v); } catch (e) { $('setInfo').textContent = 'That doesn\'t look like a link.'; return; }
    var k = u.searchParams.get('k');
    if (u.protocol !== 'https:') { $('setInfo').textContent = 'It needs to be the https link.'; return; }
    if (!k && !/•/.test(v)) { $('setInfo').textContent = 'The link needs the ?k=... part (your key).'; return; }
    base = u.origin; localStorage.setItem(K.base, base);
    if (k) { key = k; localStorage.setItem(K.key, key); }
    $('setInfo').textContent = 'Checking...';
    status().then(function () { $('setInfo').textContent = online ? 'Linked. ADAM is online.' : 'Saved. ADAM isn\'t reachable right now; messages will queue.'; if (online) setTimeout(function () { $('setup').hidden = true; }, 900); });
  };

  // ---------- voice out ----------
  var unlocked = false;
  function unlockAudio() {
    if (unlocked) return; unlocked = true;
    player.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';
    player.play().catch(function () {});
  }
  function speak(text) {
    var t = text.replace(/```[\s\S]*?```/g, ' ').replace(/[*_#`>|]/g, '').replace(/https?:\/\/\S+/g, 'the link').slice(0, 900);
    mode('speak', 'ADAM', '');
    api('/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: t }), timeout: 30000 })
      .then(function (r) { if (!r.ok) throw new Error(); return r.blob(); })
      .then(function (b) { player.src = URL.createObjectURL(b); player.onended = function () { idle(); }; return player.play(); })
      .catch(function () { idle('Reply is above (voice unavailable).'); });
  }

  // ---------- voice in: hold the ring ----------
  var ctx = null, src = null, proc = null, mute = null, pcm = [], holding = false, t0 = 0, stream = null, lvl = $('lvl');
  function micReady() {
    if (stream) return Promise.resolve();
    return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).then(function (s) {
      stream = s; ctx = ctx || new (window.AudioContext || window.webkitAudioContext)(); src = ctx.createMediaStreamSource(s);
    });
  }
  function down(e) {
    e.preventDefault(); unlockAudio(); player.pause();
    if (!online) { idle('ADAM offline: type instead and it will queue.'); return; }
    if (waiting) { mode('think', 'WORKING', 'ADAM is still on the last one. Tap Stop to cut in.'); return; }
    if (!navigator.mediaDevices) { idle('Microphone unavailable. Type instead.'); return; }
    var first = !stream; holding = true;
    if (ctx && ctx.state === 'suspended') ctx.resume();
    micReady().then(function () {
      if (ctx.state === 'suspended') ctx.resume();
      if (first && !holding) { idle('Mic is ready. Now hold the ring and talk.'); return; }
      if (holding) start();
    }).catch(function () { holding = false; idle('Mic blocked. Allow the microphone for this app.'); });
  }
  function start() {
    pcm = []; t0 = Date.now();
    proc = ctx.createScriptProcessor(4096, 1, 1); mute = ctx.createGain(); mute.gain.value = 0;
    proc.onaudioprocess = function (ev) {
      var d = ev.inputBuffer.getChannelData(0), s = 0;
      pcm.push(new Float32Array(d));
      for (var i = 0; i < d.length; i += 8) s += d[i] * d[i];
      lvl.style.transform = 'scale(' + (1 + Math.min(0.55, Math.sqrt(s / (d.length / 8)) * 6)).toFixed(3) + ')';
      if (Date.now() - t0 > 60000) up();
    };
    src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
    if (navigator.vibrate) navigator.vibrate(18);
    mode('listen', 'LISTENING', 'Talk now. Let go to send.');
  }
  function up() {
    if (!holding) return; holding = false;
    if (!proc) return;
    var rate = ctx.sampleRate, parts = pcm, ms = Date.now() - t0;
    proc.onaudioprocess = null;
    try { src.disconnect(proc); proc.disconnect(); mute.disconnect(); } catch (e) { /* fine */ }
    proc = null; pcm = []; lvl.style.transform = '';
    if (navigator.vibrate) navigator.vibrate(10);
    if (ms < 450) { idle('Hold the ring while you talk, then let go.'); return; }
    mode('think', 'DECODING', 'Turning that into words...');
    api('/stt', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav(parts, rate), timeout: 30000 })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || r.status); return j; }); })
      .then(function (j) { var text = String(j.text || '').trim(); if (!text) { idle('Didn\'t catch that. Try again a little closer.'); return; } send(text); })
      .catch(function (e) { add('err', 'Voice didn\'t go through (' + esc(e.message) + '). You can type instead.'); idle(); });
  }
  function wav(parts, rate) {
    var len = 0, o = 0, i;
    parts.forEach(function (c) { len += c.length; });
    var all = new Float32Array(len);
    parts.forEach(function (c) { all.set(c, o); o += c.length; });
    var ratio = rate / 16000, n = Math.floor(len / ratio), buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    var w = function (p, s) { for (var k = 0; k < s.length; k++) v.setUint8(p + k, s.charCodeAt(k)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 16000, true); v.setUint32(28, 32000, true);
    v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
    for (i = 0; i < n; i++) {
      var a = Math.floor(i * ratio), b = Math.min(len, Math.floor((i + 1) * ratio)), s = 0;
      for (var j = a; j < b; j++) s += all[j];
      s = Math.max(-1, Math.min(1, s / Math.max(1, b - a)));
      v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return buf;
  }
  var ptt = $('ptt');
  ptt.addEventListener('pointerdown', down);
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (t) { ptt.addEventListener(t, up); });
  ptt.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  // ---------- start ----------
  if (!base || !key) { setOnline(false, 'setup'); showLimits(null); openSetup(); } else status();
  setInterval(function () { if (document.visibilityState === 'visible' && !waiting) status(); }, 20000);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') { status(); checkUpdate(); } });
  window.addEventListener('online', status);
  // updates: a new push to GitHub Pages reaches the installed app on the next open
  function checkUpdate() {
    fetch('version.json?t=' + Date.now(), { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; })
      .then(function (v) { if (v && v.version && v.version !== VERSION && !waiting) location.reload(); }).catch(function () {});
  }
  setTimeout(checkUpdate, 3000);
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(function () {});
})();
