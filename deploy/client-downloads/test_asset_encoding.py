import re
import unittest

from asset_encoding import ASSET, HEADER, MAP, VARIABLE, enable_asset_encoding

SITE = '''server {
    server_name org.humguard.com;
    location / {
        proxy_pass http://127.0.0.1:46375;
        proxy_set_header Accept-Encoding "";
        sub_filter_once on;
        sub_filter '</body>' '<script defer src="/client-downloads/entry.js"></script></body>';
    }
}
'''


class AssetEncodingTest(unittest.TestCase):
    def test_repeat_and_scope(self):
        other = SITE.replace('org.', 'other.').replace('46375', '39850')
        original = other + SITE + other
        fixed = enable_asset_encoding(original)
        self.assertEqual(fixed, enable_asset_encoding(fixed))
        self.assertTrue(fixed.startswith(MAP + other))
        self.assertEqual(fixed[len(MAP):].replace(HEADER + VARIABLE, HEADER + '""'), original)

    def test_paths(self):
        for asset in ('/assets/index-BrEZOrho.js', '/assets/index-Df3WaS8u.css', '/assets/a.b-12-_5678.js'):
            self.assertRegex(asset, ASSET)
        for uri in ('/', '/ZM/dashboard', '/nuphos.html', '/api/state', '/assets/assistant-v1.js',
                    '/client-downloads/entry.js', '/assets/a-abcdefgh.js.map', '/other/a-abcdefgh.js',
                    '/assets/ip/a-abcdefgh.js', '/assets/a-abcdefgh.html', '/assets/a-abcdefgh.js/'):
            self.assertIsNone(re.fullmatch(ASSET, uri))

    def test_refuse_ambiguous_or_unknown_sites(self):
        for site in ('', SITE + SITE, SITE.replace('org.', 'login.'), SITE.replace('46375','39850'),
                     SITE.replace('""', '$http_accept_encoding'), MAP + SITE):
            with self.assertRaises(ValueError):
                enable_asset_encoding(site)


if __name__ == '__main__':
    unittest.main()
