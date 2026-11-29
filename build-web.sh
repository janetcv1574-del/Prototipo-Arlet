#!/bin/sh
# Arma la versión web (Vercel) en public/index.html, a partir de las mismas piezas de src/.
# Si existen SUPABASE_URL y SUPABASE_PUBLISHABLE_KEY (en Vercel, o en .env.local para trabajar local),
# la app usa cuentas reales con Supabase. Si no, guarda todo en el navegador, como antes.
# La llave SECRETA de Supabase nunca se usa aquí: esta página la vería cualquiera.
cd "$(dirname "$0")"
if [ -f .env.local ]; then
  # lee solo las dos variables públicas, sin ejecutar el archivo
  for v in SUPABASE_URL SUPABASE_PUBLISHABLE_KEY; do
    eval "cur=\${$v:-}"
    if [ -z "$cur" ]; then
      val=$(grep -E "^$v=" .env.local | tail -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//")
      [ -n "$val" ] && export "$v=$val"
    fi
  done
fi
# limpia espacios y un /rest/v1/ pegado por error al final de la dirección
SUPABASE_URL=$(printf '%s' "${SUPABASE_URL:-}" | tr -d '[:space:]' | sed -e 's#/rest/v1/*$##' -e 's#/auth/v1/*$##' -e 's#/*$##')
SUPABASE_PUBLISHABLE_KEY=$(printf '%s' "${SUPABASE_PUBLISHABLE_KEY:-}" | tr -d '[:space:]')
case "${SUPABASE_PUBLISHABLE_KEY:-}" in
  sb_secret_*|*service_role*) echo "ERROR: SUPABASE_PUBLISHABLE_KEY parece la llave SECRETA. Usa la publishable (sb_publishable_...)." >&2; exit 1;;
esac
mkdir -p public
S=src
SB_JS="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/dist/umd/supabase.js"
{
  printf '<!doctype html>\n<html lang="es">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">\n'
  cat $S/head.html $S/base.css $S/extra.css
  printf '</style>\n</head>\n<body>\n'
  sed -e '1d' -e '$d' $S/body.html
  if [ -n "${SUPABASE_URL:-}" ] && [ -n "${SUPABASE_PUBLISHABLE_KEY:-}" ]; then
    printf '<script src="%s"></script>\n' "$SB_JS"
  fi
  printf '<script>\nwindow.ARLET_WEB = true;\n'
  if [ -n "${SUPABASE_URL:-}" ] && [ -n "${SUPABASE_PUBLISHABLE_KEY:-}" ]; then
    printf 'window.ARLET_SUPABASE = { url: "%s", key: "%s" };\n' "$SUPABASE_URL" "$SUPABASE_PUBLISHABLE_KEY"
  fi
  cat $S/0-config.js $S/1-core.js $S/planes.js $S/2-ai.js $S/3-ui.js $S/4-bienvenida.js $S/5-inicio.js $S/6-views.js $S/7-cuenta-admin.js $S/7b-nube.js $S/8-actions.js
  printf '</script>\n</body>\n</html>\n'
} > public/index.html
if [ -n "${SUPABASE_URL:-}" ]; then echo "Arlet web armada CON cuentas (Supabase)."; else echo "Arlet web armada SIN cuentas (datos en el navegador)."; fi
