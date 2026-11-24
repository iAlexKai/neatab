import {displayHost, idleLabel, idleGroup, IDLE_GROUPS, INACTIVE_MS, tabSections} from './core.mjs';
const $ = id => document.getElementById(id);
const send = message => chrome.runtime.sendMessage(message);
const VIEWS = {
  all: {heading: '所有标签页', note: '按窗口、分组和标签栏顺序列出当前打开的标签页。地址完全相同的视为重复，只保留最近活跃的一个；正在显示、已固定或正在播放声音的不会被关闭。',
    emptyTitle: '没有打开的标签页', emptyText: ''},
  inactive: {heading: '不活跃标签页', note: '按多久没有切换到分组，可以按组关闭。时长只算你在用电脑的时间，锁屏、休眠、离开超过 10 分钟和 Chrome 退出期间不计入。「全部关闭」只关闭超过 12 小时未访问的标签页。正在显示、已固定或正在播放声音的标签页不会列出。',
    emptyTitle: '没有可整理的标签页', emptyText: '除了正在显示、已固定或正在播放声音的，没有其他打开的标签页。'}
};
let view = location.hash === '#inactive' ? 'inactive' : 'all';
let state = {all: [], groups: [], inactive: [], now: Date.now()};
// The toast's undo: reopen closed tabs, or put sorted tabs back.
let undo = null;
let toastTimer;
const SORTED = {title: '已按标题首字母排序', recent: '已按最近活跃排序'};

async function refresh() {
  try {
    const [all, inactive] = await Promise.all([send({type: 'all-tabs'}), send({type: 'inactive'})]);
    if (!all?.ok || !inactive?.ok) throw new Error('后台服务暂不可用，请刷新页面');
    state = {all: all.items, groups: all.groups || [], inactive: inactive.items, now: all.now};
    render();
    $('error').hidden = true;
  } catch (error) { showError(String(error)); }
}

function render() {
  const duplicates = state.all.filter(t => t.duplicate === 'close');
  const stale = state.inactive.filter(t => t.idle >= INACTIVE_MS);
  const windows = [...new Set(state.all.map(t => t.windowId))];
  const number = id => windows.length > 1 ? windows.indexOf(id) + 1 : 0;
  $('all-count').textContent = state.all.length;
  $('inactive-count').textContent = stale.length;
  for (const name of Object.keys(VIEWS)) $('view-' + name).setAttribute('aria-selected', String(name === view));
  const copy = VIEWS[view];
  $('heading').textContent = copy.heading;
  $('note').textContent = copy.note;
  $('empty-title').textContent = copy.emptyTitle;
  $('empty-text').textContent = copy.emptyText;
  const items = view === 'all' ? state.all : state.inactive;
  const targets = view === 'all' ? duplicates : stale;
  $('summary').textContent = view === 'all'
    ? `${state.all.length} 个标签页${windows.length > 1 ? `，${windows.length} 个窗口` : ''} · ${duplicates.length ? `${duplicates.length} 个重复` : '没有重复'}`
    : stale.length ? `${stale.length} 个标签页超过 12 小时未访问` : '最近 12 小时内访问过所有标签页';
  const label = view === 'all' ? '关闭重复页' : '全部关闭';
  $('primary').textContent = targets.length ? `${label} (${targets.length})` : label;
  $('primary').disabled = !targets.length;
  $('empty').hidden = !!items.length;
  $('sort').hidden = view !== 'all' || !items.length;
  if (view === 'all') {
    $('list').replaceChildren(...windows.map(id => {
      const tabs = state.all.filter(t => t.windowId === id);
      const section = document.createElement('section');
      if (windows.length > 1) {
        const title = document.createElement('h2');
        title.textContent = `窗口 ${number(id)} · ${tabs.length} 个`;
        section.append(title);
      }
      section.append(...tabSections(tabs, state.groups).map(tabRun));
      return section;
    }));
  } else {
    // Oldest first, so each bucket is a contiguous run of the sorted list.
    $('list').replaceChildren(...IDLE_GROUPS.map(group => {
      const tabs = items.filter(t => idleGroup(t.idle) === group);
      if (!tabs.length) return '';
      const section = document.createElement('section');
      const head = document.createElement('div'); head.className = 'group-head';
      const title = document.createElement('h2'); title.textContent = `${group.label} · ${tabs.length} 个`;
      const close = document.createElement('button'); close.className = 'text-button group-close';
      close.textContent = '关闭本组';
      close.addEventListener('click', () => closeTabs({type: 'close-inactive', ids: tabs.map(t => t.id), minIdle: group.min}));
      head.append(title, close);
      const ul = document.createElement('ul');
      ul.append(...tabs.map(tab => row(tab, {text: idleLabel(tab.idle)}, number(tab.windowId))));
      section.append(head, ul);
      return section;
    }));
  }
}

function tabRun({group, tabs}) {
  const ul = document.createElement('ul');
  ul.append(...tabs.map(tab => row(tab, tagFor(tab))));
  if (!group) { ul.className = 'ungrouped'; return ul; }
  const block = document.createElement('div'); block.className = 'tab-group';
  block.dataset.color = group.color || 'grey';
  const head = document.createElement('div'); head.className = 'tab-group-head';
  const name = document.createElement('span'); name.className = 'tab-group-name';
  name.textContent = group.title || '未命名分组';
  const count = document.createElement('span'); count.textContent = `${tabs.length} 个`;
  head.append(name, count);
  block.append(head, ul);
  return block;
}

function tagFor(tab) {
  if (tab.duplicate === 'close') return {text: '重复 · 将关闭', kind: 'duplicate'};
  if (tab.duplicate === 'keep') return {text: '重复 · 保留', kind: 'keep'};
  if (tab.active) return {text: '当前', kind: ''};
  if (tab.discarded) return {text: '已释放内存', kind: ''};
  return null;
}

function row(tab, tag, windowNumber = 0) {
  const li = document.createElement('li');
  if (tag?.kind) li.className = tag.kind;
  const open = document.createElement('button'); open.className = 'tab'; open.title = tab.title;
  const letter = document.createElement('span'); letter.className = 'letter';
  letter.textContent = (displayHost(tab.url) || tab.title).slice(0, 1).toUpperCase();
  const info = document.createElement('span'); info.className = 'info';
  const title = document.createElement('span'); title.className = 'title'; title.textContent = tab.title;
  const host = document.createElement('span'); host.className = 'host';
  host.textContent = [displayHost(tab.url), tab.pinned ? '已固定' : '', windowNumber ? `窗口 ${windowNumber}` : '']
    .filter(Boolean).join(' · ');
  info.append(title, host); open.append(letter, info);
  if (tag) {
    const label = document.createElement('span'); label.className = 'tag'; label.textContent = tag.text;
    open.append(label);
  }
  open.addEventListener('click', async () => {
    try {
      await chrome.tabs.update(tab.id, {active: true});
      await chrome.windows.update(tab.windowId, {focused: true});
    } catch (error) { showError(String(error)); await refresh(); }
  });
  const close = document.createElement('button'); close.className = 'close';
  close.textContent = '×'; close.title = '关闭'; close.setAttribute('aria-label', `关闭 ${tab.title}`);
  close.addEventListener('click', () => closeTabs({type: 'close-tab', id: tab.id}));
  li.append(open, close);
  return li;
}

async function closeTabs(message) {
  try {
    const result = await send(message);
    if (!result?.ok) throw new Error(result?.error || '关闭失败');
    if (result.closed.length) toast(`已关闭 ${result.closed.length} 个标签页`, async () => {
      const reopened = await send({type: 'restore-closed', items: result.closed});
      if (reopened?.restored < result.closed.length) showError(`${result.closed.length - reopened.restored} 个内部页面无法由扩展重新打开`);
    });
    await refresh();
  } catch (error) { showError(String(error)); }
}

async function sortTabs(by) {
  try {
    const result = await send({type: 'sort-tabs', by});
    if (!result?.ok) throw new Error(result?.error || '排序失败');
    if (result.moved) toast(`${SORTED[by]}，移动了 ${result.moved} 个标签页`, () => send({type: 'restore-order', items: result.previous}));
    else toast(`${SORTED[by].replace('已', '已经是')}`);
    await refresh();
  } catch (error) { showError(String(error)); }
}

function toast(text, action = null) {
  undo = action;
  $('toast-text').textContent = text;
  $('undo').hidden = !action;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; undo = null; }, 8000);
}

function showError(error) { $('error').textContent = error; $('error').hidden = false; }

for (const button of document.querySelectorAll('[data-view]')) button.addEventListener('click', () => {
  view = button.dataset.view;
  history.replaceState(null, '', '#' + view);
  render();
});
window.addEventListener('hashchange', () => { view = location.hash === '#inactive' ? 'inactive' : 'all'; render(); });
$('primary').addEventListener('click', () => view === 'all'
  ? closeTabs({type: 'close-duplicates', ids: state.all.filter(t => t.duplicate === 'close').map(t => t.id)})
  : closeTabs({type: 'close-inactive', ids: state.inactive.map(t => t.id), minIdle: INACTIVE_MS}));
$('undo').addEventListener('click', async () => {
  const pending = undo; undo = null;
  clearTimeout(toastTimer); $('toast').hidden = true;
  if (!pending) return;
  try { await pending(); } catch (error) { showError(String(error)); }
  await refresh();
});
for (const button of document.querySelectorAll('[data-sort]')) button.addEventListener('click', () => sortTabs(button.dataset.sort));
document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
await refresh();
setInterval(refresh, 30000);
