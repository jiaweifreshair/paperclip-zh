#!/bin/bash
# Initial install only. Run from the verified private release directory.
set -euo pipefail
umask 077
test "$(hostname)" = "${ZM_EXPECTED_HOST:?Set the verified deployment host}"
f=Zhimai-0.177.1-macos-arm64.zip
sum=d4414ff124f44bc0b72c30c31160e63ef9f80cffba17c1d3ba81ec2038da3322
echo "$sum  $f" | sha256sum --check -
base=/opt/zhimai-downloads
conf=/etc/zhimai-downloads.json
unit=/etc/systemd/system/zhimai-downloads.service
root=/var/lib/zhimai-downloads
src=deploy/client-downloads
ng=$(readlink -f /etc/nginx/sites-enabled/zhimai-organization-1228)
for file in "$base" "$root" "$unit" "$conf"; do test ! -e "$file"; done
test "$(df -Pm /var/lib | awk 'END{print $4}')" -ge 1600
nginx -t
cp -p "$ng" before.conf
changed=0
failed(){
  trap - ERR
  if [ "$changed" = 1 ]; then
    cp -p before.conf "$ng"
    nginx -t && systemctl reload nginx
  fi
  systemctl disable --now zhimai-downloads.service 2>/dev/null || true
  echo 'Downloads not enabled'
}
trap failed ERR
install -d -m 755 "$base" "$base/$src" "$base/$src/public" "$base/server/src/jeecg"
install -m 755 /var/lib/zhimai-board-live-1228/app/node/bin/node "$base/node"
install -m 644 server/src/jeecg/client-releases.mjs "$base/server/src/jeecg/"
install -m 644 "$src"/public/{entry.js,client.css,index.html,client.js} "$base/$src/public/"
install -m 644 "$src"/{server.mjs,manage.py} "$base/$src/"
install -d -g www-data -m 2750 "$root"
python3 - <<'PY'
import json,re,uuid,os
from pathlib import Path
vals={}
for file in ('/etc/zhimai-storage-1228/board.env','/etc/zhimai-runtime-1228/board.env','/etc/zhimai-runtime-1228/initialize-company.env'):
    for line in Path(file).read_text().splitlines():
        m=re.fullmatch(r"""(ZM_COMPANY_ID|ZM_TENANT)=['"]?([0-9a-f-]+)['"]?""",line)
        if m: vals[m[1]]=m[2]
assert vals['ZM_TENANT']=='1001'
with open('/etc/zhimai-downloads.json','x') as h:
    json.dump(dict(tenant=1001,prefix='ZM',companyId=str(uuid.UUID(vals['ZM_COMPANY_ID'])),root='/var/lib/zhimai-downloads'),h)
PY
chgrp www-data "$conf"
chmod 640 "$conf"
python3 "$base/$src/manage.py" publish 0.177.1 "$f" --sha256 "$sum" --notes '使用组织账号登录完整工作台，查看协同任务。支持打开本机 Grok Bot，预填问题并由你确认发送。'
install -m 644 "$src/zhimai-downloads.service" "$unit"
systemctl daemon-reload
systemctl start zhimai-downloads
for n in {1..20}; do curl -fsS -m 3 -o /dev/null http://127.0.0.1:46379/client-downloads 2>/dev/null && break; sleep .5; done
curl -fsS -m 4 http://127.0.0.1:46379/client-downloads |grep -q '智脉客户端'
test "$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:46379/api/zhimai/client-releases)" = 401
runuser -u www-data -- sha256sum "$root/0.177.1/$f" |grep -q "$sum"
runuser -u www-data -- test -r "$root/index.json"
python3 - "$ng" <<'PY'
from pathlib import Path
import sys,re
f=Path(sys.argv[1])
s=f.read_text()
a=re.search(r'(?m)^([ \t]*)location /\s*\{\s*proxy_pass http://127\.0\.0\.1:46375;',s)
assert a and s.count('proxy_pass http://127.0.0.1:46375;')==1
assert 'server_name org.humguard.com;' in s[:a.start()].rsplit('server {',1)[1]
assert 'client-releases' not in s
link="""
        proxy_set_header Accept-Encoding "";
        sub_filter_once on;
        sub_filter '</body>' '<script defer src="/client-downloads/entry.js"></script></body>';
"""
s=s[:a.start()]+Path('deploy/client-downloads/download-locations.conf').read_text()+a.group(0)+link+s[a.end():]
sys.path.insert(0, 'deploy/client-downloads')
from asset_encoding import enable_asset_encoding
Path('candidate.conf').write_text(enable_asset_encoding(s))
PY
cmp -s "$ng" before.conf
changed=1
cat candidate.conf > "$ng"
nginx -t
systemctl reload nginx
for n in {1..12}; do
  if curl -fsS -m 5 --noproxy '*' --resolve org.humguard.com:443:127.0.0.1 https://org.humguard.com/client-downloads | grep -q '智脉客户端'; then break; fi
  sleep .5
done
curl -fsS -m 5 --noproxy '*' --resolve org.humguard.com:443:127.0.0.1 https://org.humguard.com/client-downloads | grep -q '智脉客户端'
test "$(curl -sS --noproxy '*' --resolve org.humguard.com:443:127.0.0.1 -m 4 -o /dev/null -w '%{http_code}' https://org.humguard.com/api/zhimai/client-releases)" = 401
systemctl enable zhimai-downloads.service
systemctl is-active zhimai-board-1228.service nginx zhimai-downloads.service
echo DOWNLOADS_READY
