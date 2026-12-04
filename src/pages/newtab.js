'use strict';

document.getElementById('f').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = document.getElementById('q').value.trim();
  if (q) api.invoke('pages:search', q);
});

function site(url, title) {
  const a = document.createElement('a');
  a.className = 'site';
  a.href = url;
  a.title = title + '\n' + url;
  a.appendChild(letterTile(url));
  const n = document.createElement('span');
  n.className = 'n';
  n.textContent = title || hostOf(url);
  a.appendChild(n);
  return a;
}

async function render() {
  const marks = (await api.invoke('pages:bookmarks')).slice(0, 12);
  const mg = document.getElementById('marks');
  mg.innerHTML = '';
  marks.forEach((m) => mg.appendChild(site(m.url, m.title)));
  document.getElementById('marks-sec').hidden = !marks.length;

  // most visited: group recent history by site, rank by visits
  const hist = await api.invoke('pages:history', '');
  const bySite = new Map();
  for (const h of hist) {
    const host = hostOf(h.url);
    const cur = bySite.get(host);
    if (!cur) bySite.set(host, { url: h.url, title: h.title, visits: h.visits, best: h.visits });
    else {
      cur.visits += h.visits;
      if (h.visits > cur.best) { cur.best = h.visits; cur.url = h.url; cur.title = h.title; }
    }
  }
  const markUrls = new Set(marks.map((m) => m.url));
  const top = [...bySite.entries()]
    .filter(([, v]) => !markUrls.has(v.url))
    .sort((a, b) => b[1].visits - a[1].visits)
    .slice(0, 8);
  const tg = document.getElementById('top');
  tg.innerHTML = '';
  top.forEach(([host, v]) => tg.appendChild(site(v.url, host)));
  document.getElementById('top-sec').hidden = !top.length;
}

api.onChanged((k) => { if (k === 'bookmarks') render(); });
render();
