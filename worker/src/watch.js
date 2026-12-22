// فحص مرتين يوميًا: حلقة ظاهرة في «آخر الحلقات» بالمصدر ولم تصل Dizi خلال 12 ساعة = خلل، فنرسل واتساب لصاحبة الموقع فقط. لا رسالة إن كان كل شيء سليمًا.
import { parseLatest } from '../../scripts/lib/qesset.mjs';

const SRC = 'https://qeseh.net';
export const SLOTS_UTC = [4, 16];                    // 8 صباحًا و8 مساءً بتوقيت مسقط
const LATE = 11.5 * 3600e3;                          // الفاصل بين الفحصين 12 ساعة (هامش لانحراف الجدولة)
const abs = (u) => new URL(u, SRC).href;
const slugOf = (u) => decodeURIComponent(new URL(u, SRC).pathname.replace(/\/$/, '').split('/').pop());
export const nice = (id) => { const m = /^(.*)-episode-(\d+)/.exec(id); return m ? m[1].replace(/-/g, ' ') + ' — حلقة ' + m[2] : id.replace(/-/g, ' '); };

export async function fetchSource() {
  try {
    const r = await fetch(SRC + '/son-bolumler/', { headers: { 'user-agent': 'DramaFamilyBot/1.0 (+personal family PWA; low-rate)', 'accept-language': 'ar' }, cf: { cacheTtl: 0 } });
    if (!r.ok) return null;
    const list = parseLatest(await r.text(), abs, slugOf);
    return list.length ? list.slice(0, 20) : null;   // الأحدث فقط: قائمتنا latest تحمل 30
  } catch { return null; }
}

// دالة نقية: تحدّث الحالة وتعيد الحلقات المتأخرة التي لم يُبلَّغ عنها
export function diffState(state, source, site, now) {
  const have = new Set(site), pending = {}, told = {};
  for (const [id, at] of Object.entries(state.told || {})) if (now - at < 14 * 864e5) told[id] = at;
  for (const [id, at] of Object.entries(state.pending || {})) if (!have.has(id) && now - at < 48 * 3600e3) pending[id] = at;
  for (const x of source) if (!have.has(x.id) && !pending[x.id]) pending[x.id] = now;
  const due = Object.keys(pending).filter((id) => now - pending[id] >= LATE && !told[id]);
  return { pending, told, due };
}

export async function runWatch(env, { site, now = Date.now(), sql, send, source = fetchSource }) {
  const d = new Date(now), hour = d.getUTCHours();
  if (!SLOTS_UTC.includes(hour)) return { skipped: 'not a slot' };
  const slot = d.toISOString().slice(0, 13);
  const row = await sql(env, "SELECT v FROM meta WHERE k='watch'").first();
  const state = row ? JSON.parse(row.v) : {};
  if (state.slot === slot) return { skipped: 'done' };
  const owner = await sql(env, "SELECT m.phone FROM meta x JOIN members m ON m.h = x.v WHERE x.k='owner' AND m.consent_at IS NOT NULL").first();
  if (!owner) return { skipped: 'no owner' };
  const save = (s) => sql(env, "INSERT INTO meta (k, v) VALUES ('watch', ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", JSON.stringify(s)).run();
  const src = await source();
  if (!src || !site) {
    const fails = (state.fails || 0) + 1;
    if (fails === 2) await send(env, owner.phone, 'Dizi: تعذّر فحص الحلقات مرتين متتاليتين (' + (!src ? 'موقع قصة عشق لا يستجيب' : 'موقعك لا يستجيب') + '). يحتاج مراجعة.');
    await save({ ...state, slot, fails, at: now });
    return { failed: fails };
  }
  const { pending, told, due } = diffState(state, src, site, now);
  const f = await sql(env, "SELECT v FROM meta WHERE k='lastfail'").first(), fail = f && JSON.parse(f.v);
  if (fail && fail.at > (state.at || now - 12 * 3600e3)) await send(env, owner.phone, 'Dizi: فشل إرسال تنبيهات حلقات لبعض المشتركين (رمز ' + fail.status + '). تحققي من اتصال واتساب في خدمة الإرسال.');
  if (due.length) {
    const lines = due.slice(0, 10).map((id) => '• ' + nice(id)).join('\n');
    const r = await send(env, owner.phone, 'Dizi: حلقات نزلت في قصة عشق من أكثر من 12 ساعة ولم تظهر في موقعك:\n' + lines + (due.length > 10 ? '\nو' + (due.length - 10) + ' غيرها' : ''));
    if (r.ok) for (const id of due) told[id] = now;
  }
  await save({ slot, pending, told, fails: 0, at: now });
  return { source: src.length, pending: Object.keys(pending).length, told: due.length };
}
