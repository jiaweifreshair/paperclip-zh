"""Apply to a build working copy of JeecgBoot. Business data and config stay outside this overlay."""
from pathlib import Path
from shutil import copyfile
from argparse import ArgumentParser
here=Path(__file__).resolve().parent
ap=ArgumentParser()
ap.add_argument('--backend',type=Path)
ap.add_argument('--nuphos-backend',type=Path, help='Nuphos apps/backend source directory')
ap.add_argument('--board',type=Path, help='Exported Paperclip root for the embedded Nuphos service')
ap.add_argument('--frontend',type=Path)
ap.add_argument('--minimal', action='store_true', help='Keep the native JeecgBoot login and branding, add only the organization entry and tenant scope in a build copy')
args=ap.parse_args()
if args.minimal:
    if not args.backend and not args.frontend and not args.board:
        ap.error('Provide a backend or frontend build copy')
    for root in (args.backend, args.frontend, args.board):
        if root and any((path/'.git').exists() for path in [root.resolve(), *root.resolve().parents]):
            raise SystemExit('Use an exported build copy, outside any git checkout.')
if args.board or args.nuphos_backend:
    if not (args.minimal and args.board and args.nuphos_backend):
        ap.error('Use --minimal with both --board and --nuphos-backend')
    target=args.board/'server/src/jeecg'
    if not (target/'server.mjs').is_file() or target.resolve().parent.parent.parent != args.board.resolve():
        raise SystemExit('Expected a Paperclip release copy.')
    copyfile(args.nuphos_backend/'src/jeecg/nuphos-service.mjs',target/'nuphos-service.mjs')
if args.backend:
    controller=args.backend/'jeecg-module-system/jeecg-system-biz/src/main/java/org/jeecg/modules/zhimai/controller'
    assert (args.backend/'jeecg-module-system').is_dir()
    controller.mkdir(exist_ok=True,parents=True)
    copyfile(here/'CollaborationDirectoryController.java', controller/'CollaborationDirectoryController.java')
if args.frontend:
    # The organization portal owns its Studio mark and localized sign-in flow.
    # Keep the collaboration app artwork only as a fallback for older exports.
    portal_theme = (args.frontend / 'public/organization.svg').is_file()
    if not portal_theme:
        icon = here.parent.parent / 'ui/public/android-chrome-192x192.png'
        for dest in ('public/logo.png', 'public/resource/img/logo.png', 'src/assets/images/logo.png',
                     'src/assets/loginmini/icon/jeecg_logo.png'):
            copyfile(icon, args.frontend / dest)
    view=args.frontend/'src/layouts/default/header'
    header=view/'index.vue'
    text=header.read_text()
    if '<PaperclipEntry' not in text:
        for tag,addition in [("  import { useUserStore }", "  import PaperclipEntry from './PaperclipEntry.vue';\n"),
                             ('      <AppSearch ', '      <PaperclipEntry />\n'),
                             ('    components: {\n','')]:
            assert tag in text, 'Unexpected header version'
            text=text.replace(tag,addition+tag,1)
        header.write_text(text.replace('    components: {\n','    components: {\n      PaperclipEntry,\n',1))
    copyfile(here/'PaperclipEntry.vue',view/'PaperclipEntry.vue')
    for app in ('paperclip', 'studio', 'nuphos'):
        copyfile(here/'paperclip.html',args.frontend/'public'/(app+'.html'))
    if args.minimal:
        home=args.frontend/'src/views/dashboard/Analysis/index.vue'
        if not home.is_file():
            raise SystemExit('Missing native landing page in JeecgBoot export')
        copyfile(here/'PersonnelHome.vue', home)
        tenant_api=args.frontend/'src/views/system/tenant/tenant.api.ts'
        text=tenant_api.read_text()
        replacement=(here/'tenant-name.ts').read_text().rstrip()
        if replacement not in text:
            start=text.index('export async function getLoginTenantName() {')
            end=text.index('\n}',start)+2
            if 'getTenantById(' not in text[start:end] or 'export const getUserTenants =' not in text:
                raise SystemExit('Unexpected native tenant API version')
            tenant_api.write_text(text[:start]+replacement+text[end:])
        locale=args.frontend/'src/settings/localeSetting.ts'
        locale.write_text(locale.read_text().replace('locale: LOCALE.EN_US,','locale: LOCALE.ZH_CN,'))
# Use the native tenant-aware list, never the cross-tenant platform list.
if args.frontend:
    users=args.frontend/'src/views/system/user/index.vue'
    text=users.read_text()
    assert 'api: listNoCareTenant' in text or 'api: list,' in text
    users.write_text(text.replace('listNoCareTenant','list'))
if args.backend:
    scope=args.backend/'jeecg-boot-base-core/src/main/java/org/jeecg/config/mybatis/MybatisPlusSaasConfig.java'
    text=scope.read_text()
    text = text.replace('Boolean OPEN_SYSTEM_TENANT_CONTROL = false;', 'Boolean OPEN_SYSTEM_TENANT_CONTROL = true;')
    if 'Boolean OPEN_SYSTEM_TENANT_CONTROL = true;' not in text:
        raise SystemExit('Unexpected tenant configuration. Stop before building.')
    scope.write_text(text)

if args.minimal and args.frontend:
    # Clear vendor example account defaults without replacing the login or its validation logic.
    import re
    for rel in ('src/views/system/loginmini/MiniLogin.vue', 'src/views/sys/login/LoginForm.vue'):
        login = args.frontend / rel
        text = login.read_text()
        text = re.sub(r"(?m)^(\s*(?:username|password): )'[^']*',", r"\1'',", text)
        if rel.endswith('/MiniLogin.vue'):
            text = text.replace('<img :src="logoImg" alt="jeecg" />',
                                '<img :src="logoImg" width="52" height="52" alt="智脉" />')
        login.write_text(text)
if args.frontend and not args.minimal and not portal_theme:
    import re
    locale=args.frontend/'src/settings/localeSetting.ts'
    locale.write_text(locale.read_text().replace('locale: LOCALE.EN_US,','locale: LOCALE.ZH_CN,'))
    login=args.frontend/'src/views/system/loginmini/MiniLogin.vue'
    text=login.read_text()
    # Keep JeecgBoot's own account login, department selection, captcha and recovery code.
    # Only replace the entry markup. Accept both the vendor and previously branded copies.
    start=text.index('<template>')
    end=text.index("""    <div v-show="type === 'forgot'" """, start)
    assert 'loginHandleClick' in text[end:] and 'handleChangeCheckCode' in text[end:]
    text=text[:start]+(here/'OrganizationLogin.html').read_text()+text[end:]
    text=re.sub(r"    username: 'admin',", "    username: '',", text)
    text=re.sub(r"    password: '[^']*',", "    password: '',", text)
    style='<style scoped src="./OrganizationLogin.css"></style>'
    if style not in text:
        text=text.rstrip()+'\n'+style+'\n'
    copyfile(here/'OrganizationLogin.css',login.parent/'OrganizationLogin.css')
    login.write_text(text)

    # The short name is a storage namespace (for example zhimai_directory).
    # Display a localized product name without changing that namespace.
    logo=args.frontend/'src/components/Application/src/AppLogo.vue'
    text=logo.read_text()
    if '{{ shortTitle }}' in text:
        text=text.replace("import { useGlobSetting } from '/@/hooks/setting';",
                          "import { useLocale } from '/@/locales/useLocale';")
        text=text.replace("const { title, shortTitle } = useGlobSetting();",
                          "const { getLocale } = useLocale();")
        text=text.replace('{{ shortTitle }}', """{{ getLocale === 'en' ? 'Zhimai' : '智脉组织管理' }}""")
        text=text.replace('<img src="../../../assets/images/logo.png" />',
                          '<img src="/logo.png" alt="" />')
        assert 'const { getLocale }' in text
        logo.write_text(text)
    text=header.read_text()
    if 'const { title } = useGlobSetting();' in text:
        text=text.replace('const { title } = useGlobSetting();',
                          """const { getLocale } = useLocale();
      const title = computed(() => getLocale.value === 'en' ? 'Zhimai' : '智脉组织管理');""")
        header.write_text(text)
