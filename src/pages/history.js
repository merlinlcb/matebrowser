'use strict';

const out = document.getElementById('out');
const q = document.getElementById('q');

function item(h) {
  const row = document.createElement('div');
  row.className = 'item';
  row.appendChild(letterTile(h.url));
  const main = document.createElement('div');
  main.className = 'main';
  main.innerHTML = '<div class="t"><a></a></div><div class="u"></div>';
  const a = main.querySelector('a');
  a.href = h.url;
  a.textContent = h.title || h.url;
  main.querySelector('.u').textContent = h.url;
  row.appendChild(main);
  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.textContent = timeLabel(h.last) + (h.visits > 1 ? ` · ${h.visits} visits` : '');
  row.appendChild(meta);
  const acts = document.createElement('div');
  acts.className = 'acts';
  const del = document.createElement('button');
  del.className = 'ghost small';
  del.textContent = 'Remove';
  del.onclick = async () => { await api.invoke('pages:history-delete', h.url); row.remove(); };
  acts.appendChild(del);
  row.appendChild(acts);
  return row;
}

async function render() {
  const list = await api.invoke('pages:history', q.value);
  out.innerHTML = '';
  if (!list.length) {
    out.innerHTML = '<div class="list"><div class="empty">' + (q.value ? 'No matches.' : 'No history yet.') + '</div></div>';
    return;
  }
  let day = '', box = null;
  for (const h of list) {
    const d = dayLabel(h.last);
    if (d !== day) {
      day = d;
      const lab = document.createElement('div');
      lab.className = 'day';
      lab.textContent = d;
      out.appendChild(lab);
      box = document.createElement('div');
      box.className = 'list';
      out.appendChild(box);
    }
    box.appendChild(item(h));
  }
}

q.addEventListener('input', debounce(render, 150));
document.getElementById('clear').onclick = async () => { if (await api.invoke('pages:history-clear')) render(); };
render();
