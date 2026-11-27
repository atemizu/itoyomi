#!/bin/sh
# Chrome Web Store に出す zip を作る。入れるのは動かすのに要るものだけ（.scout・test・tools・README は入れない）。
# 名前は _locales の extName（manifest の name は __MSG_extName__）、版は manifest.json から読む。
# アイコン（色つき icon{16,32,48,128}.png と灰色 grey{16,32,48,128}.png）がそろっていなければ止まる。
# manifest.json に version_name がある（手元の検証用の版）なら止まる。
set -eu
cd "$(dirname "$0")/.."
if grep -q '"version_name"' manifest.json; then echo "manifest.json に version_name があります（手元の検証用の版）。ストア用の zip は作りません。" >&2; exit 1; fi
miss=""
for p in icon grey; do
  for n in 16 32 48 128; do
    f="icons/$p$n.png"
    if [ ! -f "$f" ]; then miss="$miss\n  $f が無い（${n}×${n}px の PNG）"; continue; fi
    w=$(sips -g pixelWidth "$f" 2>/dev/null | awk '/pixelWidth/{print $2}'); h=$(sips -g pixelHeight "$f" 2>/dev/null | awk '/pixelHeight/{print $2}')
    fmt=$(sips -g format "$f" 2>/dev/null | awk '/format/{print $2}')
    [ "$w" = "$n" ] && [ "$h" = "$n" ] && [ "$fmt" = "png" ] || miss="$miss\n  $f は ${n}×${n}px の PNG でない（いま ${w:-?}×${h:-?} ${fmt:-?}）"
  done
done
if [ -n "$miss" ]; then
  printf "アイコンが足りないので zip を作りません:%b\n置き場所: %s/icons/\n" "$miss" "$(pwd)" >&2
  exit 1
fi
for l in ja en zh_CN zh_TW ko es pt_BR fr de; do [ -f "_locales/$l/messages.json" ] || { echo "_locales/$l/messages.json が無い" >&2; exit 1; }; done
STAGE=$(mktemp -d); trap 'rm -rf "$STAGE"' EXIT
mkdir "$STAGE/icons"
cp manifest.json background.js jev.js defaults.js generic.js content.js content.css nico-main.js popup.html popup.js options.html options.js "$STAGE/"
cp icons/icon16.png icons/icon32.png icons/icon48.png icons/icon128.png icons/grey16.png icons/grey32.png icons/grey48.png icons/grey128.png "$STAGE/icons/"
cp -R _locales "$STAGE/"
OUT=$(python3 - "${1:-}" <<'PY'
import json, sys, os, re
m = json.load(open('manifest.json'))
name = m['name']
if name.startswith('__MSG_'):
    key = name[6:-2]
    name = json.load(open(f"_locales/{m.get('default_locale', 'en')}/messages.json"))[key]['message']
safe = re.sub(r'[^\w.-]+', '-', name).strip('-') or 'extension'
print(sys.argv[1] or os.path.expanduser(f"~/Downloads/{safe}-{m['version']}.zip"))
PY
)
rm -f "$OUT"
(cd "$STAGE" && zip -X -q -r "$OUT" .)
unzip -l "$OUT"
echo "$OUT"
