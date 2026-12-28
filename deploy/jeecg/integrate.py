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
    if 'class="zm-login-name"' not in text:
        text=text.replace('<img :src="logoImg" alt="jeecg" />','<strong class="zm-login-name" style="font-size:28px;color:#155487">智脉</strong>')
        text=text.replace('<img :src="adTextImg" />','<div style="font-size:42px;font-weight:650;color:white;text-align:center">组织管理</div><p style="font-size:20px;color:white;text-align:center">用户　·　部门　·　角色</p>')
        text=re.sub(r"    username: 'admin',", "    username: '',", text)
        text=re.sub(r"    password: '[^']*',", "    password: '',", text)
        text=text.replace('class="aui-flex-box" :class="activeIndex === \'phoneLogin\'', 'v-if="false" class="aui-flex-box" :class="activeIndex === \'phoneLogin\'')
        text=text.replace('<a-form @keyup.enter.native="loginHandleClick">','<a-form v-if="false" @keyup.enter.native="loginHandleClick">')
        for method in ('codeHandleClick','registerHandleClick'):
            text=text.replace('<a class="aui-linek-code aui-flex-box" @click="'+method+'"', '<a v-if="false" class="aui-linek-code aui-flex-box" @click="'+method+'"')
        login.write_text(text)
    icon=here.parent.parent.parent/'nuphos/apps/desktop/build/icon.png'
    if icon.exists(): copyfile(icon,args.frontend/'public/logo.png')
