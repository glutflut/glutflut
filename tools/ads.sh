#!/usr/bin/env bash
# Page loads and steps to playing per ad link (/a/<city>/<ad>), daily totals only.
#
#   set -a; . ~/.config/elements/env; set +a
#   tools/ads.sh [days]        # default 14; ELEMENTS_DB, ELEMENTS_DB_VIA
set -euo pipefail
days="${1:-14}"
[[ "$days" =~ ^[0-9]+$ ]] || { echo "usage: tools/ads.sh [days]" >&2; exit 1; }
: "${ELEMENTS_DB:?set ELEMENTS_DB}"
. "$(dirname "$0")/../db/tunnel.sh"
db_tunnel
psql "$ELEMENTS_DB" -X -q -P pager=off -v days="$days" <<'SQL'
SET default_transaction_read_only = on;
SELECT split_part(code, ':ad:', 2) AS ad,
       coalesce(sum(hits) FILTER (WHERE code LIKE 'open:%'), 0) AS opened,
       coalesce(sum(hits) FILTER (WHERE code LIKE 'step:ask:%'), 0) AS asked,
       coalesce(sum(hits) FILTER (WHERE code LIKE 'step:nopos:%'), 0) AS no_location,
       coalesce(sum(hits) FILTER (WHERE code LIKE 'step:away:%'), 0) AS elsewhere,
       coalesce(sum(hits) FILTER (WHERE code LIKE 'step:join:%'), 0) AS joined,
       coalesce(sum(hits) FILTER (WHERE code LIKE 'step:leave:%'), 0) AS to_browser
FROM analytics.link_day
WHERE code LIKE '%:ad:%' AND day > current_date - :days
GROUP BY 1 ORDER BY joined DESC, opened DESC;
SQL
