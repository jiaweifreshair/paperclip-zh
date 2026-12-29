"""Check the generated private inputs without touching DNS or a real database."""
from pathlib import Path
import sys
import unittest
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from render import render


class Sites(unittest.TestCase):
    def test_pinned_origin_and_company(self):
        company = uuid.uuid4()
        sites = render('example.org', company, 71)
        for filename in ('paperclip.env', 'ontology.env'):
            self.assertIn('ZM_ORG_URL=https://login.example.org\n', sites[filename])
            self.assertIn('ZM_TENANT=71\n', sites[filename])
            self.assertIn('ZM_COMPANY_ID=' + str(company), sites[filename])
        self.assertIn('VITE_ZHIMAI_STUDIO_ORIGIN=https://ontology.example.org\n', sites['portal.env'])
        self.assertIn('ZM_ORIGIN=https://org.example.org\n', sites['nuphos.env'])
        self.assertIn('ZM_LOGIN_POLICY=jeecg\n', sites['nuphos.env'])
        self.assertNotIn('LOCAL_STUDIO=', sites['ontology.env'])
        self.assertNotIn('ZM_LOCAL_TEST=', sites['paperclip.env'])
        conf = sites['organization.conf']
        self.assertIn('proxy_set_header Host 127.0.0.1:39850;', conf)
        self.assertEqual(conf.count('listen 443 ssl;'), 3)
        self.assertEqual(conf.count('proxy_pass http://127.0.0.1:'), 3)
        self.assertNotIn('studio.example.org', conf)
        for alias, target in [('paperclip','org.example.org/'),('studio','ontology.example.org/'),('nuphos','org.example.org/nuphos.html')]:
            self.assertIn(f'location = /{alias}.html {{ return 302 https://{target}; }}', conf)

    def test_no_default_tenant_or_untrusted_directives(self):
        self.assertNotIn('ZM_TENANT=', render('example.org', uuid.uuid4())['paperclip.env'])
        for zone in ('a', 'https://example.org', 'example.org; include x', 'a.b\nfoo.net'):
            with self.assertRaises(ValueError):
                render(zone, uuid.uuid4(), 71)
        for tenant in (0, -1, 2147483648):
            with self.assertRaises(ValueError):
                render('example.org', uuid.uuid4(), tenant)


if __name__ == '__main__':
    unittest.main()
