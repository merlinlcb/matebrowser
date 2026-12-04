'use strict';

const KIND = {
  search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
  url: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.7 2.5 14.3 0 17M12 3.5c-2.5 2.7-2.5 14.3 0 17"/>',
  history: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/>',
  bookmark: '<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>',
};

const list = document.getElementById('list');

function row(item, i, selected) {
  const r = document.createElement('div');
  r.className = 'row' + (i === selected ? ' sel' : '');
  r.innerHTML = '<span class="kind ' + item.type + '"><svg viewBox="0 0 24 24">' + (KIND[item.type] || KIND.url) +
                '</svg></span><span class="text"><span class="title"></span><span class="url"></span></span>';
  r.querySelector('.title').textContent = item.title;
  r.querySelector('.url').textContent = item.type === 'search' ? '' : item.url;
  // mousedown, not click: the address bar's blur would hide this view before a click lands
  r.addEventListener('mousedown', (e) => { e.preventDefault(); window.popup.pick(i); });
  return r;
}

window.popup.onRender((items, selected) => {
  list.innerHTML = '';
  items.forEach((it, i) => list.appendChild(row(it, i, selected)));
});
