"""Generate new, unprivileged deployment inputs only. No DNS, certificates or server changes."""
import argparse
import re
import uuid
from pathlib import Path

def render(zone, company, tenant=None):
    label = r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
    if len(zone) > 240 or not re.fullmatch(rf'(?:{label}\.)+[a-z]{{2,63}}', zone):
        raise ValueError('Expected a parent DNS zone')
    if tenant is not None and not (0 < tenant <= 2147483647):
        raise ValueError('Expected a positive tenant id')
    if company.version != 4:
        raise ValueError('Use a dedicated UUID v4')
    login, board, studio = [p + '.' + zone for p in ('login', 'org', 'ontology')]
    backend = 'http://127.0.0.1:18080/jeecg-boot'
    directory = f'ZM_ORG_URL=https://{login}\n'
    common = (directory + f'JEECG_URL={backend}\nZM_COMPANY_ID={company}\n'
              + (f'ZM_TENANT={tenant}\n' if tenant else '# ZM_TENANT must be supplied after native tenant creation\n'))
    files = {
        'portal.env': (f'VITE_GLOB_API_URL=/jeecgboot\nVITE_GLOB_DOMAIN_URL=https://{login}/jeecgboot\n'
                       f'VITE_ZHIMAI_BOARD_ORIGIN=https://{board}\nVITE_ZHIMAI_STUDIO_ORIGIN=https://{studio}\n'),
        'jeecg.env': ('SERVER_ADDRESS=127.0.0.1\nSERVER_PORT=18080\n'
                      'SERVER_SERVLET_CONTEXT_PATH=/jeecg-boot\n'
                      'SPRING_PROFILES_ACTIVE=prod\n'
                      'SA_TOKEN_TOKEN_NAME=X-Access-Token\nSA_TOKEN_IS_READ_HEADER=true\n'),
        'paperclip.env': (common + f'ZM_ORIGIN=https://{board}\nZM_PORT=46375\nZM_RUNNER=statistics\n'
                          '# Inject DATABASE_URL from the Paperclip service secret store\n'),
        'ontology.env': (common + f'STUDIO_AUTH=jeecg\nSTUDIO_CLOUD_ORIGIN=https://{studio}\nPORT=39850\n'
                         '# Inject a separate DATABASE_URL for Ontology Studio\n'),
        'nuphos.env': 'ZM_LOGIN_POLICY=jeecg\n' + directory + f'ZM_ORIGIN=https://{board}\n',
    }

    def proxy(host, upstream, location='/', ws=False):
        extra = ('        proxy_set_header Upgrade $http_upgrade;\n'
                 '        proxy_set_header Connection $zm_conn_upgrade;\n') if ws else '        proxy_set_header Connection "";\n'
        return f'''    location {location} {{
        proxy_pass http://127.0.0.1:{upstream};
        proxy_http_version 1.1;
        proxy_set_header Host {host};
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Real-IP $remote_addr;
{extra}        proxy_read_timeout 300s;
        proxy_buffering off;
    }}'''

    def site(name, content):
        return f'''server {{
    listen 80;
    server_name {name};
    location ^~ /.well-known/acme-challenge/ {{ root /var/www/acme; }}
    location / {{ return 308 https://{name}$request_uri; }}
}}
server {{
    listen 443 ssl;
    server_name {name};
    ssl_certificate /etc/letsencrypt/live/{name}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/{name}/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    client_max_body_size 32m;
    add_header Referrer-Policy no-referrer always;
    add_header X-Content-Type-Options nosniff always;
{content}
}}
'''

    front = '''    root /srv/zhimai/portal/dist;
    index index.html;
    location / { try_files $uri $uri/ /index.html; }
    location = /jeecgboot { return 404; }
    location ^~ /jeecgboot/actuator { return 404; }
    location ^~ /jeecgboot/druid { return 404; }
    location ^~ /jeecgboot/swagger { return 404; }
    location ^~ /jeecgboot/v3/api-docs { return 404; }
    location ^~ /jeecgboot/zhimai/directory/studio { return 404; }
''' + proxy('$host', '18080/jeecg-boot/', '/jeecgboot/', True)
    # Preserve bookmarks without opening the organization login form.
    front += (f'    location = /paperclip.html {{ return 302 https://{board}/; }}\n'
              f'    location = /studio.html {{ return 302 https://{studio}/; }}\n'
              f'    location = /nuphos.html {{ return 302 https://{board}/nuphos.html; }}\n')
    # Studio deliberately checks the loopback Host and compares Origin to the HTTPS site.
    files['organization.conf'] = (
        'map $http_upgrade $zm_conn_upgrade { default upgrade; "" close; }\n\n'
        + site(login, front)
        + site(board, proxy('$host', '46375', ws=True))
        + site(studio, '    location ^~ /v1/ { return 404; }\n' + proxy('127.0.0.1:39850', '39850'))
    )
    return files

if __name__ == '__main__':
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--zone', required=True)
    ap.add_argument('--company', required=True, type=uuid.UUID)
    ap.add_argument('--tenant', type=int)
    ap.add_argument('--out', type=Path, required=True)
    args = ap.parse_args()
    result = render(args.zone, args.company, args.tenant)
    args.out.mkdir(parents=True, exist_ok=False, mode=0o700)
    for name, text in result.items():
        (args.out / name).write_text(text, encoding='utf-8')
    if not args.tenant:
        print('Preview only. Supply ZM_TENANT after creating the organization in JeecgBoot.')
