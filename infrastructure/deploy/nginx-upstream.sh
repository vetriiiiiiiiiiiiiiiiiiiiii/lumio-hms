#!/usr/bin/env bash
# Writes the nginx upstream for the Lumio HMS API: one line per API process (API_INSTANCES, default 1).
# Process 1 is lumio-hms-api on 4100; processes 2..N are lumio-hms-api@4101.. Sourced by deploy and setup.
write_lumio_upstream() {
  local n="${1:-1}" out=/etc/nginx/conf.d/lumio-hms-upstream.conf tmp
  [[ "$n" =~ ^[1-8]$ ]] || { echo "API_INSTANCES must be 1-8 (got '$n')" >&2; return 2; }
  tmp=$(mktemp)
  {
    echo "# Written by lumio-hms-deploy from API_INSTANCES=$n. Do not edit by hand."
    echo "upstream lumio_hms_api {"
    for ((i = 0; i < n; i++)); do echo "  server 127.0.0.1:$((4100 + i)) max_fails=1 fail_timeout=5s;"; done
    echo "}"
  } > "$tmp"
  install -m 644 "$tmp" "$out"
  rm -f "$tmp"
}
