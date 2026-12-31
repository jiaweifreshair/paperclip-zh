#!/bin/bash
# Run as root from an authenticated, digest-checked release on the Shanghai host.
set -euo pipefail
umask 077
test "$(hostname)" = "${ZM_EXPECTED_HOST:?Set the verified deployment host}"
test "$(id -u)" = 0
test "$(df -Pm /var/lib|awk 'END{print $4}')" -ge 1800
exec 8>/run/zhimai-memory-install.lock
flock -n 8
src="$PWD"
home=/var/lib/zhimai-board-live-1228/app
root=$home/zhimai-20261228/paperclip-zh
app=$root/server
p=/etc/zhimai-runtime-1228
svc=zhimai-board-1228
node=$home/node/bin/node
js=$app/src/jeecg
out=$js/assistant-v1
ui=$root/ui/dist-organization
venv=/opt/zhimai-memory-v1
test ! -e "$out" && test ! -e "$ui/assets/assistant-v1.js" || exit 2
systemctl is-active --quiet "$svc"
[[ ${ZM_PILOT_USERNAME:-} =~ ^[a-z0-9_-]{1,64}$ ]]
[[ ${ZM_TENANT:-} =~ ^[0-9]{1,10}$ ]]
member=$(docker exec -i zhimai1228-sql-1 sh -ec '
    export MYSQL_PWD="$(cat /run/secrets/sqlapp)"
    exec mysql -h127.0.0.1 -uzm_identity --default-character-set=utf8mb4 -N -B --database=jeecg-boot
' <<SQL
SELECT DISTINCT u.id FROM sys_user u JOIN sys_user_tenant m ON m.user_id=u.id
WHERE m.tenant_id=$ZM_TENANT AND m.status='1' AND u.status=1 AND u.del_flag=0 AND lower(u.username)='$ZM_PILOT_USERNAME';
SQL
)
[[ $member =~ ^[a-zA-Z0-9_-]{1,80}$ ]]
python3 patch-entry.py "$root" "$src" "$member"
"$node" --check server.pilot.mjs
echo TARGET_OK
if [[ ! -x "$venv/bin/python" ]]; then
  test ! -e "$venv"
  mkdir -m755 "$venv"
  (umask 022; /usr/bin/python3.12 -m venv --without-pip "$venv")
fi
test -d "$venv" && test ! -L "$venv"
if [[ ! -f "$venv/dependencies-ready" ]]; then
  # Install wheels only, no source builds or arbitrary post-install scripts.
  (umask 022; /usr/bin/python3.12 -I -m pip --isolated --python "$venv/bin/python" install --disable-pip-version-check --no-cache-dir --only-binary=:all: --no-compile --retries 2 --timeout 60 --index-url https://pypi.org/simple -r payload/deploy/zhimai-memory/requirements.txt >pip.log 2>&1) || { tail -5 pip.log; exit 3; }
  touch "$venv/dependencies-ready"
fi
echo DEPENDENCIES_OK
cp -p "$js/server.mjs" server.before
cp -p "$ui/index.html" index.before
changed=0
health(){
 for i in {1..60}; do
  if systemctl is-active --quiet "$svc" && [[ $(curl -sm2 -o /dev/null -w '%{http_code}' http://127.0.0.1:46375/ZM/chats) == 200 ]]; then return 0; fi
  sleep 1
 done
 return 1
}
restore(){
 trap - ERR
 if [[ $changed = 1 ]]; then
   cp -p server.before "$js/server.mjs"; cp -p index.before "$ui/index.html"
   systemctl restart "$svc"; health
   echo PRIOR_SERVICE_RESTORED
 fi
 if [[ -d "$out" ]]; then mv "$out" "$out.inactive.$(date +%s)"; fi
 if [[ -f "$ui/assets/assistant-v1.js" ]]; then mv "$ui/assets/assistant-v1.js" "$src/withdrawn.js"; fi
 exit 4
}
trap restore ERR
cp -R payload "$out"
cp pilot.json "$out/pilot.json"
chown -R --reference="$js/server.mjs" "$out"
find "$out" -type d -exec chmod 700 {} +
find "$out" -type f -exec chmod 600 {} +
systemd-run --quiet --wait --collect --pipe -p User="$svc" -p Group="$svc" -p DynamicUser=yes \
  -p StateDirectory=zhimai-board-live-1228 -p StateDirectoryMode=0700 \
  -p WorkingDirectory="$app" -p EnvironmentFile=/etc/zhimai-storage-1228/board.env \
  -p EnvironmentFile="$p/board.env" -p EnvironmentFile="$p/initialize-company.env" \
  -p NoNewPrivileges=yes -p RuntimeMaxSec=75 "$node" --input-type=module - <check-install.mjs
cmp -s server.before "$js/server.mjs"
cmp -s index.before "$ui/index.html"
install -m600 -o "$(stat -c %u "$ui/index.html")" -g "$(stat -c %g "$ui/index.html")" assistant-v1.js "$ui/assets/assistant-v1.js"
changed=1
cat server.pilot.mjs > "$js/server.mjs"
systemctl restart "$svc"
health
cat index.pilot.html > "$ui/index.html"
curl -fsS -m 8 http://127.0.0.1:46375/assets/assistant-v1.js | cmp - assistant-v1.js
for api in api nuphos-api; do
 code=$(curl -sm8 -o /dev/null -w '%{http_code}' -H 'Origin: https://org.humguard.com' -H 'Content-Type: application/json' -d '{"action":"home"}' "http://127.0.0.1:46375/$api/assistant")
 test "$code" = 401
done
systemctl is-active zhimai-downloads nginx "$svc"
trap - ERR
echo ASSISTANT_ACTIVE
