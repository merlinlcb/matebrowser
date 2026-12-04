'use strict';

const out = document.getElementById('out');

function button(label, action, id, cls = 'ghost small') {
  const b = document.createElement('button');
  b.className = cls;
  b.textContent = label;
  b.onclick = () => api.invoke('pages:download-action', id, action);
  return b;
}

function item(d) {
  const row = document.createElement('div');
  row.className = 'item';
  const main = document.createElement('div');
  main.className = 'main';
  const t = document.createElement('div');
  t.className = 't';
  t.textContent = d.filename;
  const u = document.createElement('div');
  u.className = 'u';
  const sizes = d.total > 0 ? `${fmtBytes(d.received)} of ${fmtBytes(d.total)}` : fmtBytes(d.received);
  const stateText = {
    progressing: d.paused ? `Paused · ${sizes}` : `Downloading · ${sizes}`,
    completed: `${fmtBytes(d.total || d.received)} · ${hostOf(d.url)}`,
    cancelled: 'Cancelled',
    interrupted: 'Failed or interrupted',
  }[d.state] || d.state;
  u.textContent = stateText;
  main.append(t, u);
  if (d.state === 'progressing' && d.total > 0) {
    const bar = document.createElement('div');
    bar.className = 'bar';
    bar.innerHTML = '<div></div>';
    bar.firstChild.style.width = Math.round((d.received / d.total) * 100) + '%';
    main.appendChild(bar);
  }
  row.appendChild(main);

  const acts = document.createElement('div');
  acts.className = 'acts';
  acts.style.opacity = 1;
  if (d.state === 'completed') acts.append(button('Open', 'open', d.id), button('Show in folder', 'show', d.id));
  else if (d.state === 'progressing') {
    acts.append(d.paused ? button('Resume', 'resume', d.id) : button('Pause', 'pause', d.id), button('Cancel', 'cancel', d.id));
  } else acts.append(button('Retry', 'retry', d.id));
  row.appendChild(acts);
  return row;
}

async function render() {
  const list = await api.invoke('pages:downloads');
  out.innerHTML = '';
  if (!list.length) { out.innerHTML = '<div class="empty">No downloads.</div>'; return; }
  list.forEach((d) => out.appendChild(item(d)));
}

document.getElementById('clear').onclick = () => api.invoke('pages:downloads-clear');
api.onChanged((k) => { if (k === 'downloads') render(); });
render();
