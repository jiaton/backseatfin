#!/bin/sh
# Fills the operator's name and contact (BSF_OPERATOR_NAME, BSF_OPERATOR_CONTACT, both
# optional) into /privacy and /terms. Run by the nginx image's entrypoint at each start, and
# once while building the image, so there are always complete pages. It never stops nginx
# from starting: if it can't write, the pages from the build (no operator named) stay.
SRC="${LEGAL_SRC:-/usr/share/nginx/legal-src}"
OUT="${LEGAL_OUT:-/usr/share/nginx/legal}"

trim() { printf '%s' "$1" | tr '\r\n\t' '   ' | sed 's/^ *//; s/ *$//'; }
html() { printf '%s' "$1" | sed "s/&/\\&amp;/g; s/</\\&lt;/g; s/>/\\&gt;/g; s/\"/\\&quot;/g; s/'/\\&#39;/g"; }
# Safe as the replacement in s|…|…|
repl() { printf '%s' "$1" | sed 's/[\\&|]/\\&/g'; }

name="$(trim "$BSF_OPERATOR_NAME")"
contact="$(trim "$BSF_OPERATOR_CONTACT")"

name_en="$(html "$name")"
name_zh="$name_en"
[ -n "$name" ] || { name_en='the operator of this server'; name_zh='本服务器的运营者'; }

contact_en="$(html "$contact")"
case "$contact" in
  '') contact_en='the same way you got access to this server' ;;
  *' '*) ;;
  http://?* | https://?*) contact_en="<a href=\"$contact_en\">$contact_en</a>" ;;
  ?*@?*.?*) contact_en="<a href=\"mailto:$contact_en\">$contact_en</a>" ;;
esac
contact_zh="$contact_en"
[ -n "$contact" ] || contact_zh='与你获得访问权限时相同的途径'

for page in privacy terms; do
  if mkdir -p "$OUT" && sed \
    -e "s|@@OPERATOR_EN@@|$(repl "$name_en")|g" \
    -e "s|@@OPERATOR_ZH@@|$(repl "$name_zh")|g" \
    -e "s|@@CONTACT_EN@@|$(repl "$contact_en")|g" \
    -e "s|@@CONTACT_ZH@@|$(repl "$contact_zh")|g" \
    "$SRC/$page.html" >"$OUT/$page.tmp" && mv "$OUT/$page.tmp" "$OUT/$page.html"; then :; else
    echo "legal pages: can't write $OUT/$page.html, keeping the one there" >&2
  fi
done
exit 0
