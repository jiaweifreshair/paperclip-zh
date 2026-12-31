"""Keep HTML rewritable for the download link. Only hashed assets negotiate encoding."""
import re
import sys
from pathlib import Path

ASSET = r'^/assets/[a-zA-Z0-9_.-]+-[a-zA-Z0-9_-]{8,}[.](?:js|css)$'
VARIABLE = '$zm_org_asset_encoding'
MAP = ('map $uri ' + VARIABLE + ' {\n'
       '    default "";\n'
       '    "~' + ASSET + '" $http_accept_encoding;\n'
       '}\n\n')
HEADER = 'proxy_set_header Accept-Encoding '


def enable_asset_encoding(config: str) -> str:
    target = list(re.finditer(
        r'(?m)^[ \t]*location /\s*\{\s*proxy_pass http://127\.0\.0\.1:46375;\s*'
        + re.escape(HEADER) + r'(""|\$zm_org_asset_encoding);', config))
    if len(target) != 1:
        raise ValueError("Expected exactly one managed board location")
    block = target[0]
    server = config[:block.start()].rsplit('server {', 1)
    if len(server) != 2 or not re.search(r'(?m)^\s*server_name org\.humguard\.com;', server[1]):
        raise ValueError("Unexpected board host")
    if block[1] == VARIABLE and config.startswith(MAP) and config.count(VARIABLE) == 2:
        return config
    if VARIABLE in config or block[1] != '""':
        raise ValueError("Unexpected encoding configuration")
    return MAP + config[:block.start(1)] + VARIABLE + config[block.end(1):]


if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python3 asset_encoding.py SITE_CONFIG > candidate.conf")
    sys.stdout.write(enable_asset_encoding(Path(sys.argv[1]).read_text()))
