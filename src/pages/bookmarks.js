'use strict';

const out = document.getElementById('out');
const q = document.getElementById('q');

function item(b) {
  const row = document.createElement('div');
  row.className = 'item';
  row.appendChild(letterTile(b.url));
  const main = document.createElement('div');
  main.className = 'main';
  main.innerHTML = '<div class="t"><a></a></div><div class="u"></div>';
  const a = main.querySelector('a');
  a.href = b.url;
  a.textContent = b.title || b.url;
  main.querySelector('.u').textContent = b.url;
  row.appendChild(main);

  const acts = document.createElement('div');
  acts.className = 'acts';
  const edit = document.createElement('button');
  edit.className = 'ghost small';
  edit.textContent = 'Edit';
  edit.onclick = () => {
    main.innerHTML = '';
    const t = document.createElement('input');
    t.value = b.title;
    t.style.width = '100%';
    const u = document.createElement('input');
    u.value = b.url;
    u.style.cssText = 'width:100%;margin-top:4px';
    main.append(t, u);
    acts.innerHTML = '';
    const save = document.createElement('button');
    save.className = 'primary small';
    save.textContent = 'Save';
    save.onclick = async () => { await api.invoke('pages:bookmark-update', b.id, { title: t.value, url: u.value }); render(); };
    const cancel = document.createElement('button');
    cancel.className = 'ghost small';
    cancel.textContent = 'Cancel';
    cancel.onclick = render;
    acts.append(save, cancel);
    acts.style.opacity = 1;
    t.focus();
  };
  const del = document.createElement('button');
  del.className = 'ghost small';
  del.textContent = 'Delete';
  del.onclick = async () => { await api.invoke('pages:bookmark-remove', b.id); };
  acts.append(edit, del);
  row.appendChild(acts);
  return row;
}

async function render() {
  const terms = q.value.toLowerCase().split(/\s+/).filter(Boolean);
  const list = (await api.invoke('pages:bookmarks'))
    .filter((b) => terms.every((t) => (b.url + ' ' + b.title).toLowerCase().includes(t)));
  out.innerHTML = '';
  if (!list.length) {
    out.innerHTML = '<div class="empty">' + (q.value ? 'No matches.' : 'No bookmarks yet.') + '</div>';
    return;
  }
  list.forEach((b) => out.appendChild(item(b)));
}

document.getElementById('add').addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = document.getElementById('add-url').value.trim();
  const title = document.getElementById('add-title').value.trim();
  const r = await api.invoke('pages:bookmark-add', url, title);
  if (r) { document.getElementById('add-url').value = ''; document.getElementById('add-title').value = ''; }
});
q.addEventListener('input', debounce(render, 120));
api.onChanged((k) => { if (k === 'bookmarks') render(); });
render();
