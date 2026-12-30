#!/usr/bin/env python3
"""言語ファイルのキーと、画面・サーバーで使っている英語の文言を突き合わせる。
使い方: python3 scripts/check_i18n.py . [--list](文言を足したら走らせ、ja.json に無いもの・使っていないものが 0 であることを確かめる)
"""
import json, re, sys
from html.parser import HTMLParser
from pathlib import Path

root = Path(sys.argv[1])
S = r"'((?:[^'\\]|\\.)*)'"
unq = lambda x: re.sub(r"\\(.)", r"\1", re.sub(r"\\u([0-9a-fA-F]{4})", lambda m: chr(int(m.group(1), 16)), x))
used = {}

def add(k, where):
    if k: used.setdefault(k, set()).add(where)

# JS(app.js と HTML の埋め込みスクリプト): t('...') と N_('...')
odd = []
for f in ['public/app.js', 'public/login.html', 'public/setup.html']:
    src = (root / f).read_text(encoding='utf-8')
    for m in re.finditer(r"\b(?:t|N_)\(" + S, src): add(unq(m.group(1)), f)
    # このスクリプトが拾えない書き方(バッククォート・ダブルクォート)は止める
    for m in re.finditer(r"\b(?:t|N_)\(\s*[`\"]", src): odd.append(f'{f}: {src[m.start():m.start() + 40]!r}')

# HTML: data-i18n(中身)と data-i18n-<属性>
class P(HTMLParser):
    def __init__(self, f): super().__init__(); self.f = f; self.want = None
    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        for k, v in a.items():
            if k.startswith('data-i18n-'): add(v or a.get(k[10:], ''), self.f)
        if 'data-i18n' in a:
            if a['data-i18n']: add(a['data-i18n'], self.f)
            else: self.want = ''
    def handle_data(self, d):
        if self.want is not None: self.want += d
    def handle_endtag(self, tag):
        if self.want is not None: add(self.want.strip(), self.f); self.want = None
for f in ['public/index.html', 'public/login.html', 'public/setup.html']:
    P(f).feed((root / f).read_text(encoding='utf-8'))

# server.js: 画面に返すメッセージ
src = (root / 'server.js').read_text(encoding='utf-8')
for pat in [r"oops\(" + S, r"tsError\(" + S, r"whyKey = " + S, r"error: " + S, r"new Error\(" + S]:
    for m in re.finditer(pat, src): add(unq(m.group(1)), 'server.js')
for m in re.finditer(r"(?:error: |oops\()[^?\n]*\? " + S + " : " + S, src):
    add(unq(m.group(1)), 'server.js'); add(unq(m.group(2)), 'server.js')

for m in re.finditer(r"\? " + S + " : why", src): add(unq(m.group(1)), 'server.js')
# 訳さないと決めたもの(サーバーの内部の文、固有名など)
KEEP_FILE = root / 'scripts' / 'i18n-keep.json'
KEEP = set(json.loads(KEEP_FILE.read_text(encoding='utf-8'))) if KEEP_FILE.exists() else set()

ja = json.loads((root / 'public/locales/ja.json').read_text(encoding='utf-8'))
missing = sorted(k for k in used if k not in ja and k not in KEEP)
unused = sorted(k for k in ja if k not in used)
keep = sorted(k for k in used if k in KEEP)
print(f'使っているキー {len(used)} / ja.json {len(ja)} / ja.json に無い {len(missing)} / 使っていない {len(unused)} / 訳さないもの {len(keep)}')
for k in missing: print('  無い:', json.dumps(k, ensure_ascii=False), sorted(used[k]))
for k in unused: print('  未使用:', json.dumps(k, ensure_ascii=False))
if '--list' in sys.argv:
    for k in keep: print('  訳さない:', json.dumps(k, ensure_ascii=False))
# 差し込みの数が訳と合っているか
for k, v in ja.items():
    if sorted(set(re.findall(r'\{\d+\}', k))) != sorted(set(re.findall(r'\{\d+\}', v))): print('  差し込みが合わない:', k)
stale = sorted(k for k in KEEP if k not in used)
for k in stale: print('  除外の一覧にあるが使っていない:', json.dumps(k, ensure_ascii=False))
for o in odd: print('  拾えない書き方(シングルクォートにする):', o)
sys.exit(1 if missing or unused or stale or odd else 0)
