import { loadData, asset, findEp, latestEpisodes } from './source.js';
import { favs, progress, downloads, persistStorage, onWrite } from './db.js';
import { $, esc, fmt, mb, toast, confirmSheet, poster, posterUrl, heartBtn, HEART, BELL, remLabel, pop, heartClick, showCard, skeletonGrid, emptyState } from './components.js';
import { continueItems, myShows, nextEp, started } from './store.js';
import { renderHome } from './home.js';
import { embedAdapter } from './bridge.js';
import { SERVERS, pickDefault, alternatives } from './servers.js';
import { canReloadNow } from './guards.js';
import { searchShows } from './search.js';
import { renderAlerts, bindShowAlert, askOnboarding } from './alerts.js';
import { getSession, prepareDb, renderLogin } from './auth.js';
import { startSync, importGuest, whenSynced } from './sync.js';

const view = $('#view'), titleEl = $('#title'), backBtn = $('#back');
// تشخيص للمطوّر فقط: يظهر عند فتح الموقع بـ ?arabtest=1 (ويُطفأ بـ ?arabtest=0). للقراءة فقط: لا أزرار ولا إرسال للمشغّل. لا يظهر للمستخدم العادي.
const arabTestOn = () => {
  try { const q = new URLSearchParams(location.search).get('arabtest'); if (q === '1') localStorage.setItem('ARAB_HD_RESUME_TEST', '1'); if (q === '0') localStorage.removeItem('ARAB_HD_RESUME_TEST'); return localStorage.getItem('ARAB_HD_RESUME_TEST') === '1'; } catch { return false; }
};
let arabMsgH = null;
function arabTestPanel(box, pl, epId) {
  let n = 0, last = ''; const types = {};
  box.innerHTML = '<div class="note" dir="ltr" style="direction:ltr;text-align:left"><b>dev: Arab HD bridge</b><div id="at-st" style="white-space:pre-wrap;font:12px/1.6 monospace"></div></div>';
  const draw = () => { const el = box.querySelector('#at-st'); if (el) el.textContent = 'build=' + BUILD + ' | episode=' + epId + ' | messages from iframe=' + n + ' ' + JSON.stringify(types) + '\nlast: ' + last; };
  if (arabMsgH) removeEventListener('message', arabMsgH);
  arabMsgH = (e) => { const f = pl.querySelector('iframe'); if (f && e.source === f.contentWindow) { n++; const d = e.data || {}; const t = d.type; types[t] = (types[t] || 0) + 1; last = JSON.stringify({ type: d.type, id: d.id, t: d.t && Math.round(d.t), d: d.d && Math.round(d.d), ok: d.ok, origin: e.origin }); draw(); } };
  addEventListener('message', arabMsgH); draw();
}
// ميزات مؤجلة (تنزيل الحلقات، الاستيراد من الملفات، زر cloud.mail.ru): مخفية من الواجهة بالكامل. البنية الداخلية باقية؛ للتطوير فقط: localStorage['df-deferred']='1'.
const DEFERRED = (() => { try { return localStorage.getItem('df-deferred') === '1'; } catch { return false; } })();
let D;
let lastIndexCheck = 0;
let cleanup = null, enterT = 0;
// مواضع التمرير المحفوظة لقوائم التصفح (الرجوع من مسلسل/حلقة يعيد المستخدم لنفس المكان)
const KEEP = ['shows', 'favs', 'recent', 'latest'], SCROLL = {}; let SHOWS_Q = '';
const LARGE = ['shows', 'favs', 'recent', 'latest', 'alerts', 'login'];
// قاعدة العرض: كل صورة داخل إطار (.pw) بوستر عمودي 2:3 (cover على نسبة قريبة جدًا فلا قص يُذكر)
document.addEventListener('load', (e) => { const i = e.target; if (!(i instanceof HTMLImageElement) || !i.naturalWidth || !i.naturalHeight) return; const w = i.closest('.pw'); if (!w) return;
  if (i.naturalWidth / i.naturalHeight > 0.9) w.classList.add('bad'); }, true);   // أي صورة غير عمودية لا تُعرض أبدًا (يظهر غلاف العنوان): لا قص ولا تمديد ولا خلفية ضبابية
view.addEventListener('scroll', () => document.body.classList.toggle('scrolled', view.scrollTop > 48), { passive: true });
// ارتفاع التطبيق = الإطار المرئي (يتبع لوحة المفاتيح وشريط Safari) فلا تتحرك الأشرطة ولا تقفز الصفحة
if (window.visualViewport) { const vv = visualViewport, fit = () => { document.documentElement.style.setProperty('--app-h', Math.round(vv.height) + 'px'); if (scrollY) scrollTo(0, 0); }; vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); fit(); }
const BUILD = 'df-v37';   // رقم النسخة (يطابق sw.js)؛ يظهر في لوحة المطوّر ?arabtest=1 فقط
let pendingReload = false, reloaded = false;   // إعادة تحميل مؤجلة بعد وصول نسخة جديدة أثناء المشاهدة
const isPlaying = () => [...document.querySelectorAll('video')].some((v) => !v.paused && !v.ended);
const demoQ = () => (D && D.demo ? '?demo=1' : '');

async function route() {
  if (cleanup) { cleanup(); cleanup = null; }
  if (pendingReload && !reloaded && canReloadNow(location.hash, isPlaying())) { reloaded = true; location.reload(); return; }   // نفّذ التحديث المؤجل عند مغادرة صفحة المشاهدة
  view.onclick = null;
  let [, name, a, b] = (location.hash || '#/home').split('/');
  if (!name || name === 'new') name = 'home';
  const TAB = { home: 'home', latest: 'home', shows: 'shows', show: 'shows', watch: 'shows', favs: 'favs', recent: 'recent', alerts: '', login: '' }[name];
  document.querySelectorAll('#tabs a').forEach((x) => x.classList.toggle('on', x.dataset.t === TAB));
  backBtn.hidden = false; // زر رجوع في كل صفحة (طلب سابق)
  const prev = document.body.dataset.page; if (KEEP.includes(prev)) SCROLL[prev] = view.scrollTop;   // احفظ موضع القائمة قبل مغادرتها
  view.scrollTop = 0;
  if (!D) {
    view.innerHTML = name === 'home' ? '' : skeletonGrid();
    if (name === 'home') { const { skeletonHome } = await import('./components.js'); view.innerHTML = skeletonHome(); }
    try { D = await loadData(); } catch { view.innerHTML = '<div class="empty">تعذّر تحميل قائمة المسلسلات.<br>تأكد من الاتصال ثم أعد المحاولة.<br><button class="pri" id="retry-data">إعادة المحاولة</button></div>'; const rd = document.getElementById('retry-data'); if (rd) rd.onclick = () => route(); return; }
  }
  // Keep the episode index fresh during navigation, without interrupting playback.
  if (!D.demo && name !== 'watch' && Date.now() - lastIndexCheck > 2 * 60 * 1000) {
    lastIndexCheck = Date.now();
    try { D = await loadData(true); } catch (e) { console.warn('index refresh deferred:', e.message); }
  }
  const R = { alerts: () => (getSession() ? renderAlerts(view) : vLogin()), login: vLogin, home: vHome, latest: vLatest, shows: vShows, favs: vFavs, recent: vRecent, show: () => vShow(decodeURIComponent(a)), watch: () => vWatch(decodeURIComponent(a), decodeURIComponent(b)) };
  titleEl.textContent = { home: 'Dizi', latest: 'الحلقات الجديدة', shows: 'المسلسلات', favs: 'المفضلة', recent: 'آخر المشاهدات', alerts: 'حسابي', login: 'تسجيل الدخول' }[name] || 'Dizi';
  if (name === 'home') titleEl.innerHTML = '<img class="wm" src="icons/dizi-wordmark.svg" alt="Dizi">';
  document.body.dataset.page = name; view.dataset.title = titleEl.textContent; view.toggleAttribute('data-large', LARGE.includes(name));
  view.classList.remove('enter'); void view.offsetWidth; view.classList.add('enter'); clearTimeout(enterT); enterT = setTimeout(() => view.classList.remove('enter'), 700);
  await (R[name] || vHome)();
  if (KEEP.includes(name) && SCROLL[name] > 0 && document.body.dataset.page === name) view.scrollTop = SCROLL[name];   // الرجوع إلى القائمة: نفس المكان تمامًا
}
backBtn.onclick = () => { if (history.length > 1) history.back(); else location.hash = '#/home'; };
addEventListener('hashchange', route);

const emptyData = () => '<div class="empty">لم تتم مزامنة فهرس المسلسلات بعد.<br>عند أول تحديث ناجح من المصدر ستظهر المسلسلات هنا.</div>';
const demoBanner = () => (D.demo ? '<div class="note">وضع تجريبي: بيانات وهمية لاختبار الواجهة فقط وليست من المصدر.</div>' : '');

// ---------- الرئيسية ----------
async function vHome() {
  if (!D.shows.length) return (view.innerHTML = emptyData());
  await renderHome(D, view, { demoBanner: demoBanner() });
}

// ---------- كل الحلقات الجديدة (حلقات لمسلسلات موجودة) ----------
async function vLatest() {
  if (!D.shows.length) return (view.innerHTML = emptyData());
  const [pa, fa] = await Promise.all([progress.all(), favs.all()]);
  const prog = new Map(pa.map((p) => [p.key, p])), fv = new Set(fa.map((f) => f.showId));
  const items = latestEpisodes(D);
  view.innerHTML = demoBanner() + (items.length ? `<div class="grid">${items.map(({ show, ep }) => {
    const p = prog.get(show.id + '|' + ep.id);
    const isNew = ep.ts && Date.now() - ep.ts < 3 * 864e5 && !(p && p.done);
    return `<div class="card"><a href="#/watch/${encodeURIComponent(show.id)}/${encodeURIComponent(ep.id)}">${poster(show)}${isNew ? '<span class="badge">حلقة جديدة</span>' : ''}<div class="t">${esc(show.title)}</div><div class="s">حلقة ${esc(ep.n)}${p && p.done ? ' ✓' : ''}</div></a>${heartBtn(show.id, fv.has(show.id))}</div>`;
  }).join('')}</div>` : '<div class="empty">لا حلقات جديدة.</div>');
  view.onclick = heartClick(view, fv);
}

// ---------- قائمة المسلسلات ----------
async function vShows() {
  if (!D.shows.length) return (view.innerHTML = emptyData());
  const fv = new Set((await favs.all()).map((f) => f.showId));
  view.innerHTML = demoBanner() + '<input class="search" id="q" type="search" placeholder="ابحث عن مسلسل" enterkeyhint="search" autocomplete="off"><div class="grid" id="g"></div>';
  const g = $('#g');
  const draw = () => {
    const qv = $('#q').value.trim(); const list = searchShows(D.shows, qv);   // بحث محلي: عربي/تركي، تساهل إملائي، الأدق أولًا
    g.innerHTML = list.length ? list.map((s) => showCard(s, { fav: fv.has(s.id) })).join('') : `<div class="empty" style="grid-column:1/-1">لا نتائج لـ «${esc(qv)}».<br><small>جرّب جزءًا من الاسم أو اسمه بالتركية.</small></div>`;
  };
  $('#q').value = SHOWS_Q; $('#q').oninput = () => { SHOWS_Q = $('#q').value; draw(); }; draw();   // البحث محفوظ مع الموضع
  g.onclick = heartClick(view, fv);
}
// ---------- المفضلة ----------
async function vFavs() {
  const fv = new Set((await favs.all()).map((f) => f.showId));
  const draw = async () => {
    const list = await myShows(D);
    view.innerHTML = demoBanner() + (list.length ? `<div class="grid">${list.map((m) => showCard(m.show, { fav: true, badge: m.hasNew ? 'حلقة جديدة' : '', sub: m.last ? 'وصلت إلى حلقة ' + m.last.epNum : '' })).join('')}</div>` : emptyState('لم تضف أي مسلسل بعد', 'اضغط ♥ على أي مسلسل ليظهر هنا.', { href: '#/shows', label: 'تصفّح المسلسلات' }));
    view.onclick = heartClick(view, fv, draw);
  };
  await draw();
}

// ---------- آخر المشاهدات (سجل المتابعة الكامل) ----------
async function vRecent() {
  const items = await continueItems(D, { all: true });
  if (!items.length) return (view.innerHTML = demoBanner() + emptyState('لم تبدأ مشاهدة أي مسلسل بعد', 'ما تشاهده يظهر هنا لتستكمله بضغطة واحدة.', { href: '#/shows', label: 'تصفّح المسلسلات' }));
  view.innerHTML = demoBanner() + `<div class="list">${items.map((it) => {
    const pct = it.hasMinute ? Math.min(100, (it.time / it.duration) * 100) : 0;
    const info = it.kind === 'finished' ? `حلقة ${it.epNum} مكتملة ✓ · آخر حلقة متاحة` : it.kind === 'next' ? `حلقة ${it.epNum} مكتملة ✓ · التالية: ${it.ep.n}` : `حلقة ${it.ep.n}${it.hasMinute ? ' · توقفت عند ' + fmt(it.time) : ' · قيد المشاهدة'}`;
    return `<div class="sw" data-id="${esc(it.show.id)}" data-t="${esc(it.show.title)}"><button class="sw-del" tabindex="-1" aria-hidden="true">إزالة</button><div class="row sw-row"><a href="#/show/${encodeURIComponent(it.show.id)}" style="display:contents">${poster(it.show)}</a><div class="m"><b>${esc(it.show.title)}</b><small>${esc(info)}</small>${remLabel(it) ? `<small class="rem">${remLabel(it)}</small>` : ''}${pct ? `<div class="bar"><i style="width:${pct}%"></i></div>` : ''}<button class="rm-mini" aria-label="إزالة ${esc(it.show.title)} من آخر المشاهدات">إزالة</button></div><a href="#/watch/${encodeURIComponent(it.show.id)}/${encodeURIComponent(it.ep.id)}"><button class="pri">${it.kind === 'next' ? 'التالية' : it.kind === 'finished' ? 'إعادة' : 'متابعة المشاهدة'}</button></a></div></div>`;
  }).join('')}</div>`;
  bindSwipeRemove(view.querySelector('.list'));
}

// إزالة من «آخر المشاهدات» بالسحب (RTL: نحو اليمين يكشف «إزالة» عند الحافة اليسرى) أو بزر «إزالة»؛ دائمًا بتأكيد، وتُخفي المسلسل من القائمة فقط (progress.hideShow): لا يُحذف تقدم ولا مفضلة.
function bindSwipeRemove(list) {
  if (!list) return;
  const W = 96, closeAll = (except) => list.querySelectorAll('.sw.open').forEach((x) => { if (x !== except) setX(x, 0, true); });
  const setX = (sw, x, anim) => { const r = sw.querySelector('.sw-row'); r.style.transition = anim ? 'transform .22s var(--ease)' : 'none'; r.style.transform = x ? `translateX(${x}px)` : ''; sw.classList.toggle('open', x >= W); sw.classList.toggle('rev', x > 0); sw.querySelector('.sw-del').tabIndex = x >= W ? 0 : -1; sw.querySelector('.sw-del').setAttribute('aria-hidden', x >= W ? 'false' : 'true'); };
  const remove = async (sw) => {
    const ok = await confirmSheet({ title: 'إزالة من آخر المشاهدات؟', text: `«${sw.dataset.t}»: يُزال من القائمة فقط. لا يُحذف تقدمك ولا مفضلتك، ويعود تلقائيًا عند مشاهدة أي حلقة منه.`, ok: 'تأكيد الإزالة', danger: true });
    if (!ok) return setX(sw, 0, true);   // إلغاء: تعود البطاقة إلى مكانها
    await progress.hideShow(sw.dataset.id); sw.classList.add('gone'); setTimeout(() => { sw.remove(); if (!list.querySelector('.sw')) route(); }, 260);
  };
  let st = null, dragged = false;
  list.addEventListener('pointerdown', (e) => { const sw = e.target.closest('.sw'); if (!sw || e.target.closest('.sw-del, .rm-mini')) return; closeAll(sw); st = { sw, x: e.clientX, y: e.clientY, base: sw.classList.contains('open') ? W : 0, lock: null, id: e.pointerId }; dragged = false; });
  list.addEventListener('pointermove', (e) => { if (!st || e.pointerId !== st.id) return; const dx = e.clientX - st.x, dy = e.clientY - st.y;
    if (st.lock === null) { if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return; st.lock = Math.abs(dx) > Math.abs(dy) * 1.4 ? 'h' : 'v'; if (st.lock === 'h') { try { st.sw.setPointerCapture(e.pointerId); } catch {} } }
    if (st.lock !== 'h') return; dragged = true; st.cur = Math.max(0, Math.min(W + 24, st.base + dx)); setX(st.sw, st.cur, false); });
  const end = () => { if (!st) return; const s = st; st = null; if (s.lock === 'h') setX(s.sw, s.cur >= W * 0.5 ? W : 0, true); };
  list.addEventListener('pointerup', end); list.addEventListener('pointercancel', end);
  list.addEventListener('click', (e) => { const sw = e.target.closest('.sw'); if (!sw) return;
    if (e.target.closest('.sw-del') || e.target.closest('.rm-mini')) { e.preventDefault(); remove(sw); return; }
    if (dragged || sw.classList.contains('open')) { e.preventDefault(); e.stopPropagation(); if (!dragged) setX(sw, 0, true); dragged = false; } }, true);
}

// ---------- صفحة المسلسل ----------
async function vShow(id) {
  const show = D.byId.get(id); if (!show) return (view.innerHTML = '<div class="empty">المسلسل غير موجود.<br><a href="#/shows"><button>كل المسلسلات</button></a></div>');
  titleEl.textContent = show.title;
  const [fv, prog, dls] = await Promise.all([favs.has(id), progress.all(), downloads.meta()]);
  const mine = new Map(prog.filter((p) => p.showId === id && started(p)).map((p) => [p.epId, p]));
  const dl = new Set(dls.map((d) => d.key));
  const last = [...mine.values()].sort((a, b) => b.updated - a.updated)[0];
  const lastEp = last && findEp(show, last.epId);
  const cont = lastEp ? (last.done ? nextEp(show, lastEp) || lastEp : lastEp) : null;
  const dlAble = show.eps.filter((e) => e.v && e.v.type === 'mp4');
  view.innerHTML = `${demoBanner()}<div class="dhero">${poster(show, 'dh-img')}<div class="dh-body"><h2>${esc(show.title)}</h2><small>${show.eps.length} حلقة</small>
    <div class="actions"><button id="fav" class="favbtn ${fv ? 'on' : ''}">${HEART}<span>${fv ? 'في المفضلة' : 'أضف للمفضلة'}</span></button><button id="wa" class="favbtn">${BELL}<span>تنبيه واتساب</span></button></div></div></div>
    <div class="actions">${cont ? `<a style="flex:1" href="#/watch/${encodeURIComponent(id)}/${encodeURIComponent(cont.id)}"><button class="pri" style="width:100%">${last.done ? 'الحلقة التالية ' + cont.n : 'متابعة المشاهدة · حلقة ' + cont.n + (last.duration ? ' (' + fmt(last.time) + ')' : '')}</button></a>` : ''}
    ${DEFERRED && dlAble.length ? '<button id="dlall">تحميل الكل</button>' : ''}</div>
    <h3 class="eps-h">الحلقات</h3><div class="eps">${show.eps.map((e) => { const p = mine.get(e.id); return `<a class="ep ${p ? (p.done ? 'done' : 'part') : ''} ${lastEp && lastEp.id === e.id ? 'last' : ''} ${DEFERRED && dl.has(id + '|' + e.id) ? 'dl' : ''}" href="#/watch/${encodeURIComponent(id)}/${encodeURIComponent(e.id)}">${esc(e.n)}</a>`; }).join('')}</div>`;
  bindShowAlert($('#wa'), id, show.title);
  $('#fav').onclick = async () => { const b = $('#fav'); const on = await favs.toggle(id); b.classList.toggle('on', on); b.querySelector('span').textContent = on ? 'في المفضلة' : 'أضف للمفضلة'; pop(b); };
  const da = $('#dlall');
  if (da) da.onclick = async () => { let n = 0; for (const e of dlAble) { if (!dl.has(id + '|' + e.id)) { try { await downloadEp(show, e, (m) => (da.textContent = m)); n++; } catch (err) { toast('توقف التحميل: ' + err.message); break; } } } da.textContent = 'تحميل الكل'; if (n) vShow(id); };
}

// ---------- المشاهدة ----------
async function downloadEp(show, ep, onProgress) {
  if (!ep.v || ep.v.type !== 'mp4') throw new Error('لا يوجد ملف قابل للتنزيل لهذه الحلقة');
  const key = show.id + '|' + ep.id;
  if (await downloads.getMeta(key)) return;
  await persistStorage();
  const r = await fetch(ep.v.src);
  if (!r.ok || !r.body) throw new Error('رفض المصدر التنزيل (' + r.status + ')');
  const total = +r.headers.get('content-length') || 0;
  if (total && navigator.storage && navigator.storage.estimate) { const e = await navigator.storage.estimate(); if (e.quota && e.quota - e.usage < total * 1.1) throw new Error('المساحة غير كافية'); }
  const reader = r.body.getReader(), chunks = []; let got = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); got += value.length; onProgress && onProgress(total ? `جارٍ التحميل ${Math.round((got / total) * 100)}%` : `جارٍ التحميل ${mb(got)}`); }
  await downloads.save(key, new Blob(chunks, { type: 'video/mp4' }), { showId: show.id, epId: ep.id, title: show.title, n: ep.n });
}

// ---------- استيراد حلقة من تطبيق الملفات (تجريبي) ----------
// الملف يُربط بالمسلسل والحلقة المفتوحة، ويُحفظ على الجهاز (IndexedDB)، ثم يعمل بمشغّل HTML5 مع الاستكمال وبلا إنترنت.
const epNumFromName = (n) => { const m = String(n).replace(/\.[^.]+$/, '').match(/(\d{1,4})(?!.*\d)/); return m ? +m[1] : null; };
async function importEp(show, ep, file) {
  if (!/^video\//.test(file.type) && !/\.(mp4|m4v|mov)$/i.test(file.name)) throw new Error('اختر ملف فيديو (mp4)');
  const n = epNumFromName(file.name);
  if (n && n !== +ep.n && !confirm(`اسم الملف يشير إلى الحلقة ${n} وأنت في الحلقة ${ep.n}. هل تريد ربطه بالحلقة ${ep.n}؟`)) throw new Error('أُلغي الاستيراد');
  // 1) المساحة: نقارن حجم الملف بالمتاح قبل أي كتابة. التقدير قد يكون تقريبيًا على iOS، لذا نعالج فشل الحفظ أيضًا (أدناه).
  let free = null;
  if (navigator.storage && navigator.storage.estimate) { const e = await navigator.storage.estimate(); if (e.quota) free = Math.max(0, e.quota - (e.usage || 0)); }
  if (free !== null && free < file.size * 1.05) throw new Error(`المساحة لا تكفي: الملف ${mb(file.size)} والمتاح نحو ${mb(free)}. احذف حلقات محفوظة أو حرّر مساحة في الجهاز ثم أعد المحاولة.`);
  await persistStorage();
  toast(`جارٍ حفظ الملف (${mb(file.size)})… لا تغلق التطبيق`);
  const key = show.id + '|' + ep.id;
  // 2) نمرّر ملف المستخدم نفسه إلى IndexedDB دون قراءته في ذاكرة الصفحة ودون slice/arrayBuffer: المتصفح ينقله من الملف إلى التخزين مباشرة.
  //    (slice فقط إن كان نوع الملف فارغًا، وهو مجرد مؤشر بلا نسخ.)
  const blob = file.type ? file : file.slice(0, file.size, 'video/mp4');
  try {
    await downloads.save(key, blob, { showId: show.id, epId: ep.id, title: show.title, n: ep.n, fname: file.name, imported: true });
    const back = await downloads.getBlob(key); // مؤشر فقط: نتحقق من الحجم دون قراءة المحتوى
    if (!back || back.size !== file.size) throw new Error('حجم الملف المحفوظ لا يطابق الأصل');
  } catch (e) {
    try { await downloads.remove(key); } catch {} // لا نترك ملفًا ناقصًا
    if (e && (e.name === 'QuotaExceededError' || /quota/i.test(e.message || ''))) throw new Error('فشل الحفظ: مساحة التخزين المخصصة للتطبيق ممتلئة. احذف حلقات محفوظة أو حرّر مساحة في الجهاز ثم أعد المحاولة.');
    if (e && e.name === 'AbortError') throw new Error('فشل الحفظ: أُلغيت العملية (غالبًا بسبب نقص المساحة). لم يُحفظ أي شيء.');
    throw new Error('فشل حفظ الملف: ' + ((e && (e.message || e.name)) || 'خطأ غير معروف'));
  }
}
function addImport(container, show, ep, onDone) {
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'video/mp4,video/*,.mp4,.m4v,.mov'; inp.hidden = true; inp.id = 'imp';
  const btn = document.createElement('button'); btn.id = 'impbtn'; btn.textContent = '📥 استيراد من الملفات'; btn.onclick = () => inp.click();
  inp.onchange = async () => { const f = inp.files && inp.files[0]; if (!f) return; try { await importEp(show, ep, f); toast('تم حفظ الحلقة'); onDone(); } catch (e) { toast(e.message || 'فشل الاستيراد'); } finally { inp.value = ''; } };
  container.append(btn, inp);
}

// مشغّل مفضّل لكل مسلسل (محليًا على الجهاز): آخر سيرفر نجح فعلًا مع هذا المسلسل. يمكن تغييره بالضغط على أي سيرفر آخر في أي وقت.
const SV_KEY = 'df-sv-show';
const showSv = (id) => { try { return (JSON.parse(localStorage.getItem(SV_KEY) || '{}'))[id] || null; } catch { return null; } };
const setShowSv = (id, k) => { try { const m = JSON.parse(localStorage.getItem(SV_KEY) || '{}'); delete m[id]; m[id] = k; const ks = Object.keys(m); for (const x of ks.slice(0, Math.max(0, ks.length - 300))) delete m[x]; localStorage.setItem(SV_KEY, JSON.stringify(m)); } catch {} };
async function vWatch(showId, epId) {
  const show = D.byId.get(showId), ep = show && findEp(show, epId);
  if (!ep) return (view.innerHTML = '<div class="empty">الحلقة غير موجودة.<br><a href="#/shows"><button>كل المسلسلات</button></a></div>');
  titleEl.textContent = `${show.title} - حلقة ${ep.n}`;
  const key = showId + '|' + epId;
  // تنقّل سريع: إن تغيّر المسار أثناء الانتظار فهذه صفحة قديمة، تتوقف ولا تلمس الصفحة الجديدة
  const h0 = location.hash, stale = () => location.hash !== h0;
  await whenSynced();   // للمسجّل: انتظر (بمهلة قصيرة) السحب الأول من الحساب حتى لا نقرأ تقدمًا ناقصًا ونكتب فوق الدقيقة الصحيحة
  const [p0, meta] = await Promise.all([progress.get(showId, epId), downloads.getMeta(key)]);
  if (stale()) return;
  const next = nextEp(show, ep);
  // سيرفران فقط: Arab HD (مشغّل مضمّن) وcloud.mail.ru.
  // cloud.mail.ru لا يُضمَّن ولا يُقرأ من داخل التطبيق: رابط الملف المباشر مرتبط بعنوان IP لمن طلبه (اختُبر: 206 لنفس الجهاز، 404 لغيره)،
  // وطلبه من المتصفح يمنعه CORS. لذلك زره يفتح صفحة الملف العامة في Safari للمشاهدة أو التنزيل.
  const ids = {}; for (const x of ep.sv || []) if (SERVERS[x[0]]) ids[x[0]] = x[1];   // معرّفات السيرفرات المضمّنة المعروفة لهذه الحلقة
  const exLink = ((ep.sv || []).find((x) => x[0] === 'e') || [])[1];
  const SRC = [];
  if (DEFERRED && meta) SRC.push({ k: 'f', name: 'الملف المحفوظ', video: true });
  if (ep.v) SRC.push({ k: 'v', name: 'مباشر', video: true });
  for (const k of Object.keys(SERVERS)) if (ids[k]) SRC.push({ k, name: SERVERS[k].name, video: false });
  if (DEFERRED && exLink) SRC.push({ k: 'e', name: 'cloud.mail.ru ↗', video: false, href: exLink });
  const dlHref = DEFERRED ? exLink || null : null;

  view.innerHTML = `${demoBanner()}<div class="player" id="pl"></div>
    <div class="actions" id="srv"></div>
    <div class="actions" id="act"></div>
    <div id="msg"></div>
    <div id="nx"></div>
    <div class="actions">${next ? `<a style="flex:1" href="#/watch/${encodeURIComponent(showId)}/${encodeURIComponent(next.id)}"><button style="width:100%">الحلقة التالية (${esc(next.n)})</button></a>` : ''}<a style="flex:1" href="#/show/${encodeURIComponent(showId)}"><button style="width:100%">كل الحلقات</button></a></div>
    <div class="actions"><button id="fav" class="favbtn">${HEART}<span>أضف للمفضلة</span></button><button id="wa" class="favbtn">${BELL}<span>تنبيه واتساب</span></button></div>`;
  const pl = $('#pl'), srv = $('#srv'), act = $('#act'), msg = $('#msg'), nxEl = $('#nx');
  // اقتراح «الحلقة التالية»: عند اقتراب النهاية فقط، مرة واحدة لكل حلقة في الجلسة، ولا يشغّل شيئًا تلقائيًا. لا يظهر إن كانت المدة غير معروفة أو لا توجد حلقة تالية.
  const NXK = 'df-nx|' + key; let nxShown = false; try { nxShown = sessionStorage.getItem(NXK) === '1'; } catch {}
  const nearEnd = (t, d) => {
    if (!next || nxShown || stale() || !(d > 120) || !(t > 0) || !(d - t <= 75 || t / d >= 0.96)) return;
    nxShown = true; try { sessionStorage.setItem(NXK, '1'); } catch {}
    nxEl.innerHTML = `<div class="nx" role="status"><span>الحلقة ${esc(next.n)} جاهزة</span><a href="#/watch/${encodeURIComponent(showId)}/${encodeURIComponent(next.id)}"><button class="pri">التالية</button></a><button class="nx-x" aria-label="لاحقًا">✕</button></div>`;
    nxEl.querySelector('.nx-x').onclick = () => { nxEl.innerHTML = ''; };
  };
  bindShowAlert($('#wa'), showId, show.title);
  const favB = $('#fav'), paintFav = (on) => { favB.classList.toggle('on', on); favB.querySelector('span').textContent = on ? 'في المفضلة' : 'أضف للمفضلة'; };
  favs.has(showId).then(paintFav);
  favB.onclick = async () => { paintFav(await favs.toggle(showId)); pop(favB); };
  const setDone = async (done) => { await progress.save(showId, ep, { done, ...(done ? {} : { time: 0 }) }, { force: true }); toast(done ? 'تم وضع علامة ✓' : 'أُعيدت الحلقة للبداية'); route(); };
  if (!p0) await progress.save(showId, ep, { done: false });
  if (stale()) return;

  let cur = null, curV = null, teardown = null, blobUrl = null, noSave = false; // noSave: أثناء «إزالة من آخر المشاهدات» لا يكتب المشغّل تقدمًا يلغي الإزالة
  const stopCur = () => { if (teardown) { teardown(); teardown = null; } curV = null; };
  cleanup = () => { stopCur(); if (blobUrl) URL.revokeObjectURL(blobUrl); };

  // مشغّل HTML5: حفظ تلقائي كل 3 ثوانٍ، واستكمال مؤكد بحدث seeked (منقول كما هو من النسخة المختبرة على iPhone)
  const mountVideo = (src, startAt) => {
    pl.innerHTML = '<video id="v" controls playsinline webkit-playsinline preload="metadata"></video>';
    const v = pl.querySelector('#v'); curV = v;
    v.addEventListener('error', () => {
      if (cur === 'e') msg.innerHTML = '<div class="note">لم يعمل cloud.mail.ru داخل التطبيق على هذا الجهاز. استخدم Arab HD أو زر «تنزيل».</div>';
      else if (cur === 'f') msg.innerHTML = '<div class="note">تعذّر تشغيل الملف المحفوظ (قد تكون صيغته غير مدعومة على هذا الجهاز). يمكنك حذفه واستيراد ملف آخر.</div>';
    });
    if (cur === 'v' && ep.v.type === 'hls' && !v.canPlayType('application/vnd.apple.mpegurl')) {
      import('https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.mjs').then((m) => { const h = new m.default(); h.loadSource(src); h.attachMedia(v); });
    } else v.src = src;
    const tail = () => Math.min(20, v.duration * 0.05);
    let armed = !(startAt > 3), tries = 0, retryT;
    const applySeek = () => {
      if (armed || !(v.duration > 0)) return;
      if (!(startAt < v.duration - tail())) { armed = true; return; }
      if (tries >= 6) return; tries++;
      try { v.currentTime = startAt; } catch {}
      clearTimeout(retryT); retryT = setTimeout(() => { if (!armed && Math.abs(v.currentTime - startAt) > 2) applySeek(); }, 1500);
    };
    for (const ev of ['loadedmetadata', 'loadeddata', 'canplay', 'play', 'playing']) v.addEventListener(ev, () => { if (!armed && Math.abs(v.currentTime - startAt) > 2) applySeek(); });
    v.addEventListener('seeked', () => { if (!armed && Math.abs(v.currentTime - startAt) <= 2) { armed = true; clearTimeout(retryT); } });
    let lastSave = 0;
    const save = (force) => {
      if (noSave) return;
      if (!armed) { if (tries >= 2 && v.currentTime > 5) armed = true; else return; }
      if (!(v.duration > 0)) return;
      const now = Date.now(); if (!force && now - lastSave < 3000) return; lastSave = now;
      const t = v.currentTime, d = v.duration; nearEnd(t, d);
      return progress.save(showId, ep, { time: t, duration: d, done: p0 && p0.done && t < d * 0.9 ? false : (d - t < tail() || t / d > 0.95) })
        .then(() => { v.dataset.savedAt = t.toFixed(1); }).catch(() => {});
    };
    v.addEventListener('timeupdate', () => save(false));
    v.addEventListener('pause', () => save(true));
    v.addEventListener('ended', () => { nearEnd(v.duration - 1, v.duration); progress.save(showId, ep, { time: v.duration, duration: v.duration, done: true }); toast('اكتملت الحلقة ✓'); });
    const vis = () => document.visibilityState === 'hidden' && save(true);
    document.addEventListener('visibilitychange', vis); addEventListener('pagehide', vis);
    teardown = () => { save(true); clearTimeout(retryT); document.removeEventListener('visibilitychange', vis); removeEventListener('pagehide', vis); try { v.pause(); v.removeAttribute('src'); v.load(); } catch {} };
  };
  // مشغّل مضمّن من سجل SERVERS. تقدم واحد لكل حلقة (showId + epId): Dizi هو المصدر الأساسي.
  // السيرفر الجديد يستعيد دقيقة Dizi (يرسلها Dizi له) لا دقيقته المحلية، ولا نقبل منه دقيقة أقدم بكثير في أول 30 ث (يمنع الكتابة فوق التقدم الصحيح عند التبديل).
  const mountServer = (k) => {
    const S = SERVERS[k], id = ids[k];
    pl.innerHTML = `<iframe src="${esc(S.url(id))}" sandbox="allow-scripts allow-same-origin allow-presentation allow-forms" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen></iframe>`;
    const ad = embedAdapter({ getFrame: () => pl.querySelector('iframe'), origin: S.origin, id });
    let okMarked = false, loaded = false, base = 0, restored = false; const guardUntil = Date.now() + 30000;
    ad.onRestore(() => { restored = true; });
    let helloSeen = false; ad.onReady(() => { helloSeen = true; });
    const helloT = setTimeout(() => { if (!helloSeen && !stale() && !msg.querySelector('.alt')) msg.insertAdjacentHTML('beforeend', '<div class="note">الاستكمال التلقائي لهذا السيرفر يعمل فقط مع إضافة Userscripts. المشاهدة تعمل بدونها.</div>'); }, 8000);
    ad.onReady(async () => { const q = await progress.get(showId, epId); const ok = q && !q.done && q.duration > 0 && q.time > 5; base = ok ? q.time : 0; ad.seekTo(ok ? q.time : null, ok ? q.duration : null); });
    ad.onProgress((t, d) => { if (!okMarked) { okMarked = true; try { localStorage.setItem('df-sv-ok', k); } catch {} setShowSv(showId, k); }
      nearEnd(t, d);
      if (stale() || noSave) return; if (!restored && Date.now() < guardUntil && base && t < base - 15) return; progress.save(showId, ep, { time: t, duration: d, done: d - t < Math.min(20, d * 0.05), by: 'ext' }).catch(() => {}); });
    const fr = pl.querySelector('iframe'); const failT = setTimeout(() => { if (loaded || stale()) return; const alts = alternatives(SRC.filter((x) => !x.href && SERVERS[x.k]).map((x) => x.k), k); if (!alts.length) { msg.innerHTML = `<div class="note">تأخر تحميل ${esc(S.name)}. قد يكون الاتصال بطيئًا. <button class="alt" id="retry-pl">إعادة تحميل المشغّل</button></div>`; const rb = msg.querySelector('#retry-pl'); if (rb) rb.onclick = () => select(k); return; } msg.innerHTML = `<div class="note">تأخر تحميل ${esc(S.name)}. <button class="alt" id="retry-pl">إعادة المحاولة</button> ${alts.map((x) => `<button class="alt" data-k="${x}">جرّب ${esc(SERVERS[x].name)}</button>`).join(' ')}</div>`; msg.querySelectorAll('.alt[data-k]').forEach((b) => (b.onclick = () => select(b.dataset.k))); const rb2 = msg.querySelector('#retry-pl'); if (rb2) rb2.onclick = () => select(k); }, 15000);
    if (fr) fr.addEventListener('load', () => { loaded = true; clearTimeout(failT); });
    teardown = () => { clearTimeout(failT); clearTimeout(helloT); ad.destroy(); };
    msg.innerHTML = S.hint ? `<div class="note">${esc(S.hint)}</div>` : '';
    if (arabTestOn()) arabTestPanel(msg, pl, epId, showId);
  };
  const drawSrv = () => {
    srv.innerHTML = SRC.map((s) => s.href
      ? `<a style="flex:1;min-width:120px" href="${esc(s.href)}" target="_blank" rel="noopener"><button style="width:100%">${esc(s.name)}</button></a>`
      : `<button data-k="${s.k}" class="${s.k === cur ? 'pri' : ''}">${esc(s.name)}</button>`).join('');
    srv.querySelectorAll('[data-k]').forEach((b) => (b.onclick = () => select(b.dataset.k)));
  };
  const select = async (k, startAt) => {
    stopCur(); msg.innerHTML = ''; cur = k;
    drawSrv();
    if (SERVERS[k]) return mountServer(k);
    if (startAt == null) { const p = await progress.get(showId, epId); if (stale()) return; startAt = p && !p.done ? p.time || 0 : 0; }
    if (k === 'v') return mountVideo(ep.v.src, startAt);
    if (k === 'f') {
      if (!blobUrl) { const b = await downloads.getBlob(key); if (stale()) return; if (!b) { toast('الملف المحفوظ غير موجود'); return; } blobUrl = URL.createObjectURL(b); }
      return mountVideo(blobUrl, startAt);
    }
  };

  const exportFile = async () => {
    const b = await downloads.getBlob(key); if (!b) return toast('الملف المحفوظ غير موجود');
    const name = `${show.title} - الحلقة ${ep.n}.mp4`.replace(/[\\/:*?"<>|]/g, ' ');
    const f = new File([b], name, { type: 'video/mp4' });
    if (navigator.canShare && navigator.canShare({ files: [f] })) { try { await navigator.share({ files: [f], title: name }); } catch (e) { if (e.name !== 'AbortError') toast('تعذّر الحفظ: ' + e.message); } }
    else { const u = URL.createObjectURL(f); const a = document.createElement('a'); a.href = u; a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 60000); }
  };

  act.innerHTML = `${dlHref ? `<a style="flex:1;min-width:120px" href="${esc(dlHref)}" target="_blank" rel="noopener"><button style="width:100%">⬇ تنزيل</button></a>` : ''}
    ${p0 && p0.done ? '<button id="rs">إعادة تشغيلها</button>' : ''}
    ${DEFERRED && meta ? `<button id="exp">حفظ في الملفات</button><button id="rm">حذف الملف المحفوظ (${mb(meta.size)})</button>` : ''}`;
  const inHistory = (await progress.all()).some((p) => p.showId === showId && started(p) && !p.hidden);
  if (stale()) return;
  // «إزالة من آخر المشاهدات»: بتأكيد، وتُخفي العنصر من القائمة فقط؛ لا يُحذف التقدم ولا المفضلة، وتعود تلقائيًا عند مشاهدة جديدة
  if (inHistory) act.insertAdjacentHTML('beforeend', '<button id="rh">إزالة من آخر المشاهدات</button>');
  if (DEFERRED) addImport(act, show, ep, () => route());
  const rh = $('#rh'); if (rh) rh.onclick = async () => { if (!(await confirmSheet({ title: 'إزالة من آخر المشاهدات؟', text: `«${show.title}»: يُزال من القائمة فقط. لا يُحذف تقدمك ولا مفضلتك، ويعود تلقائيًا عند مشاهدة أي حلقة منه.`, ok: 'تأكيد الإزالة', danger: true }))) return; noSave = true; stopCur(); await progress.hideShow(showId); toast('أُزيل من آخر المشاهدات'); route(); };
  const rs = $('#rs'); if (rs) rs.onclick = () => setDone(false);
  const ex = $('#exp'); if (ex) ex.onclick = exportFile;
  const rm = $('#rm'); if (rm) rm.onclick = async () => { stopCur(); await downloads.remove(key); route(); };

  if (!SRC.length) {
    // لا سيرفر معروف لهذه الحلقة بعد: الحلقات القديمة تُفهرس تدريجيًا في الخلفية. نقول ذلك، والمصدر الخارجي خيار ثانوي
    pl.style.cssText = 'aspect-ratio:auto;background:none';
    pl.innerHTML = `<div class="empty-card"><b>جارٍ فهرسة سيرفرات هذه الحلقة</b><p>جرّب حلقة أحدث أو عد لاحقًا.</p><a href="${esc(ep.url)}" target="_blank" rel="noopener"><button>فتح الحلقة في المصدر ↗</button></a></div>`;
    return;
  }
  let pref = null; try { pref = localStorage.getItem('df-sv-ok'); } catch {}
  const playable = SRC.filter((s) => !s.href);
  if (!playable.length) { pl.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;width:100%;height:100%;background:#000;color:#aaa;font-size:15px;padding:16px;text-align:center">لا يوجد مشغّل متاح لهذه الحلقة الآن.</div>'; return; }
  const first = (DEFERRED && meta && 'f') || pickDefault(playable.map((s) => s.k), playable.some((s) => s.k === showSv(showId)) ? showSv(showId) : pref);
  select(first);
}

// ---------- تشغيل وتحديث دوري ----------
if ('serviceWorker' in navigator) {
  // عند وصول نسخة جديدة نعيد التحميل مرة واحدة ليظهر التحديث فورًا (لا نقطع مشاهدة حلقة).
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!hadController || reloaded) return; if (canReloadNow(location.hash, isPlaying())) { reloaded = true; location.reload(); } else pendingReload = true; });
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
// ---------- الحساب (Google): جزء من الموقع، والتصفح مفتوح بلا دخول ----------
function vLogin() {
  if (getSession()) { location.replace('#/alerts'); return; }
  titleEl.textContent = 'حسابي';
  view.innerHTML = '<div class="empty-card" id="guest-card"><p>سجّل الدخول لحفظ مفضلتك ومكان وصولك في الحلقات.<br>ويمكنك أيضًا تفعيل تنبيهات واتساب للحلقات الجديدة.</p><div id="g-btn" style="display:flex;justify-content:center;min-height:44px"></div><p id="g-err" style="margin-top:12px;color:var(--danger,#c0392b)"></p></div>';
  const err = (c) => { document.getElementById('g-err').textContent = c === 'not_invited' ? 'هذا الحساب غير مسموح له بالدخول حاليًا.' : c === 'network' ? 'تعذّر الاتصال، أعد المحاولة.' : 'تعذّر تسجيل الدخول، حاول مرة أخرى.'; };
  renderLogin(document.getElementById('g-btn'), { onDone: () => { location.hash = '#/alerts'; location.reload(); }, onError: err }).catch(() => err('network'));
}
// إشعار لطيف مرة واحدة فقط للضيف عند أول إضافة للمفضلة (يُحفظ محليًا فلا يتكرر)؛ لا يعيق الاستخدام ويُغلق بسهولة
function favNudge() {
  try { if (localStorage.getItem('df-fav-nudge')) return; localStorage.setItem('df-fav-nudge', '1'); } catch { return; }
  const d = document.createElement('div'); d.id = 'fav-nudge'; d.setAttribute('role', 'status');
  d.style.cssText = 'position:fixed;inset-inline:12px;bottom:76px;z-index:40;background:var(--surface,#fff);color:var(--text,#222);border:1px solid var(--border,#ddd);border-radius:var(--radius,12px);box-shadow:0 4px 16px rgba(0,0,0,.15);padding:12px 14px;display:flex;gap:10px;align-items:center;font-size:14px;line-height:1.6';
  d.innerHTML = '<span style="flex:1">سجّل دخولك لحفظ مسلسلاتك وآخر حلقة وصلت إليها، واستكمل من أي جهاز لك.</span><a href="#/alerts"><button class="pri" id="fn-go">تسجيل الدخول</button></a><button id="fn-x" aria-label="إغلاق">✕</button>';
  document.body.append(d);
  d.querySelector('#fn-x').onclick = () => d.remove(); d.querySelector('#fn-go').onclick = () => d.remove();
}
if (!getSession()) onWrite((t, v) => { if (t === 'fav' && v.on) favNudge(); });
(async () => {
  prepareDb(); await importGuest();
  const top = document.getElementById('top'), ac = document.createElement('a');
  ac.id = 'acct'; ac.href = '#/alerts';
  if (getSession()) { ac.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>'; ac.setAttribute('aria-label', 'حسابي'); }
  else ac.textContent = 'تسجيل الدخول';
  top.append(ac);
  persistStorage();
  route();
  if (getSession()) startSync().then(async () => { try { askOnboarding(await (await import('./auth.js')).authApi('/api/profile'), () => (location.hash = '#/alerts')); } catch {} });
})();
// فحص الحلقات الجديدة كل 5 دقائق، وعند العودة إلى التطبيق
const refresh = async () => { if (document.visibilityState !== 'visible' || !D) return; try { const reg = await navigator.serviceWorker.getRegistration(); if (reg) reg.update(); } catch {} try { const n = await loadData(true); if (n.updated !== D.updated) { D = n; if (/#\/(home|new|shows|latest)?$/.test(location.hash) || !location.hash) route(); } } catch {} };
setInterval(refresh, 5 * 60 * 1000);
document.addEventListener('visibilitychange', refresh);

// توحيد الأرقام: أرقام لاتينية 0-9 فقط في كل نص معروض (تُحوَّل الهندية ٠-٩ والفارسية ۰-۹ إن جاءت من المصدر).
// عقد النص فقط: لا تمس الروابط ولا القيم ولا معرّفات البيانات ولا المخزَّن.
export const latinDigits = (s) => String(s).replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (d) => d.charCodeAt(0) & 15);
{
  const SKIP = /^(SCRIPT|STYLE|IFRAME|INPUT|TEXTAREA)$/;
  const conv = (n) => { if (n.nodeType === 3) { const v = n.nodeValue; if (/[\u0660-\u0669\u06F0-\u06F9]/.test(v)) n.nodeValue = latinDigits(v); } else if (n.nodeType === 1 && !SKIP.test(n.tagName)) n.childNodes.forEach(conv); };
  const mo = new MutationObserver((ms) => { mo.disconnect(); ms.forEach((m) => (m.type === 'characterData' ? conv(m.target) : m.addedNodes.forEach(conv))); mo.observe(document.body, { childList: true, subtree: true, characterData: true }); });
  conv(document.body); mo.observe(document.body, { childList: true, subtree: true, characterData: true });
}
