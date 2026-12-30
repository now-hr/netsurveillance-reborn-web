'use strict';
// 画面の文言の切り替え。言語ファイル(/locales/<言語>.json)のキーは元の英語の文言そのもの(gettext 式)で、値が訳。
// 訳が無いキーは英語のまま出す。差し込む値は {0} {1} で書く。
(() => {
  const LANGS = [['en', 'English'], ['ja', '日本語']];
  let saved = null; try { saved = localStorage.getItem('nvr.lang'); } catch {}
  const lang = LANGS.some(([l]) => l === saved) ? saved : /^ja\b/i.test(navigator.language || '') ? 'ja' : 'en';
  document.documentElement.lang = lang;
  let dict = {};
  const fill = (s, a) => s.replace(/\{(\d+)\}/g, (m, i) => i < a.length ? String(a[i]) : m);
  const t = (text, ...args) => fill(Object.prototype.hasOwnProperty.call(dict, text) ? dict[text] : String(text), args);
  // 表に置く英語の文言の印(訳すのは表示するときに t() で)
  const N_ = s => s;
  // サーバーの { error, key, args } を訳す(key があれば差し込みつき、無ければ error をそのまま引く)
  const err = j => j && j.key ? t(j.key, ...(j.args || [])) : t(j && j.error || '');
  // HTML の固定の文言: data-i18n(中身)、data-i18n-title などの属性。値が空なら今の英語をキーにする
  function apply(root = document) {
    for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n || el.textContent.trim());
    for (const a of ['title', 'placeholder', 'aria-label'])
      for (const el of root.querySelectorAll(`[data-i18n-${a}]`)) el.setAttribute(a, t(el.getAttribute(`data-i18n-${a}`) || el.getAttribute(a) || ''));
  }
  function setLang(l) { try { localStorage.setItem('nvr.lang', l); } catch {} location.reload(); }
  // 言語の選択(変えたら再読み込み)
  const langSelect = (attrs = {}) => {
    const s = document.createElement('select');
    for (const k in attrs) s.setAttribute(k, attrs[k]);
    for (const [l, name] of LANGS) { const o = document.createElement('option'); o.value = l; o.textContent = name; o.selected = l === lang; s.append(o); }
    s.addEventListener('change', () => setLang(s.value));
    return s;
  };
  // 日付の表示に使うロケール(計算用の 'en-CA' は呼び出し側でそのまま使う)
  const dateLocale = lang === 'ja' ? 'ja-JP' : 'en-GB', monthLocale = lang === 'ja' ? 'ja-JP' : 'en';
  // 描画の前に言語ファイルを読み終える。読めなければ英語で続ける
  // 返事が来ないまま止まらないよう、5 秒で諦める
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  if (ctl) setTimeout(() => ctl.abort(), 5000);
  const ready = (lang === 'en' ? Promise.resolve() : fetch('/locales/' + lang + '.json', ctl ? { signal: ctl.signal } : {}).then(r => r.ok ? r.json() : {}).then(j => { if (j && typeof j === 'object') dict = j; }))
    .catch(() => {}).then(() => apply());
  Object.assign(window, { t, N_, I18N: { lang, langs: LANGS, ready, apply, err, setLang, langSelect, dateLocale, monthLocale } });
})();
