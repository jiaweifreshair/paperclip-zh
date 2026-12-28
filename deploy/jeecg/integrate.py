"""Apply to a build working copy of JeecgBoot. Business data and config stay outside this overlay."""
from pathlib import Path
from shutil import copyfile
from argparse import ArgumentParser
here=Path(__file__).resolve().parent
ap=ArgumentParser()
ap.add_argument('--backend',type=Path)
ap.add_argument('--frontend',type=Path)
args=ap.parse_args()
if args.backend:
    controller=args.backend/'jeecg-module-system/jeecg-system-biz/src/main/java/org/jeecg/modules/zhimai/controller'
    assert (args.backend/'jeecg-module-system').is_dir()
    controller.mkdir(exist_ok=True,parents=True)
    copyfile(here/'CollaborationDirectoryController.java', controller/'CollaborationDirectoryController.java')
if args.frontend:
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
# Use the native tenant-aware list, never the cross-tenant platform list.
if args.frontend:
    users=args.frontend/'src/views/system/user/index.vue'
    text=users.read_text()
    assert 'api: listNoCareTenant' in text or 'api: list,' in text
    users.write_text(text.replace('listNoCareTenant','list'))
if args.backend:
    scope=args.backend/'jeecg-boot-base-core/src/main/java/org/jeecg/config/mybatis/MybatisPlusSaasConfig.java'
    text=scope.read_text()
    assert 'Boolean OPEN_SYSTEM_TENANT_CONTROL = ' in text
    scope.write_text(text.replace('Boolean OPEN_SYSTEM_TENANT_CONTROL = false;', 'Boolean OPEN_SYSTEM_TENANT_CONTROL = true;'))

if args.frontend:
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
    icon=here.parent.parent.parent/'nuphos/apps/desktop/build/icon.png'
    if icon.exists(): copyfile(icon,args.frontend/'public/logo.png')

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
