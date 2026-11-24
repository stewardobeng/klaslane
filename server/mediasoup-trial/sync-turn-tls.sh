#!/bin/sh
set -eu
trial=/opt/gradroom-stack/mediasoup-trial
source=/var/lib/caddy/.local/share/caddy/certificates/acme-v02.api.letsencrypt.org-directory/gradroom.steprotech.com/gradroom.steprotech.com
destination=/run/chalkline-turn
install -d -m 0750 -o 65534 -g 65534 "$destination"
changed=0
for pair in crt:crt key:key; do
  kind=${pair%:*}
  if ! cmp -s "$source.$kind" "$destination/tls.$kind"; then
    install -m 0400 -o 65534 -g 65534 "$source.$kind" "$destination/tls.$kind"
    changed=1
  fi
done
configuration=$(mktemp)
trap 'unlink "$configuration"' EXIT
cat "$trial/turnserver.conf" > "$configuration"
printf 'static-auth-secret=%s\n' "$(cat "$trial/.turn-key")" >> "$configuration"
if ! cmp -s "$configuration" "$destination/turnserver.conf"; then
  install -m 0400 -o 65534 -g 65534 "$configuration" "$destination/turnserver.conf"
  changed=1
fi
if [ "$changed" = 1 ] && systemctl is-active --quiet chalkline-turn.service; then
  systemctl kill -s HUP chalkline-turn.service
fi
