// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { ManagedBoardSidebar } from './ManagedBoard';
import { initializeLanguage } from '@/i18n/workbench';
const v=vi.hoisted(()=>({authorized:true,newTask:vi.fn(),location:{pathname:'/ZM/business-flows',search:'?tab=collaboration&assistant=1'}}));
vi.mock('@/lib/router',()=>({useLocation:()=>v.location}));
vi.mock('../../context/CompanyContext',()=>({useCompany:()=>({selectedCompany:{name:'智脉', id:'co',issuePrefix:'ZM'}})}));
vi.mock('@/context/DialogContext',()=>({useDialogActions:()=>({openNewIssue:v.newTask})}));
vi.mock('../../components/SidebarNavItem',()=>({SidebarNavItem:({to,label,active}: {to:string,label:string,active?:boolean})=><a href={to} data-active={active}>{label}</a>}));
vi.mock('../../components/ZhimaiBrand',()=>({SidebarBrand:()=> <span>智脉</span>}));
vi.mock('@/i18n/LanguagePicker',()=>({LanguagePicker:()=> <span>语言</span>}));
vi.mock('./Workspace.jsx',()=>({Workspace:()=>null}));
vi.mock('./BoardAssistantAccess',()=>({useBoardAssistant:()=>v.authorized?{accountKey:'current'}:null}));
vi.mock('./OrganizationModelMenu',()=>({OrganizationModelMenu:()=> <button>连接模型</button>}));
vi.mock('./GanglionEditor' ,()=>({GanglionEditor:()=>null}));
let root:ReturnType<typeof createRoot>|undefined;const host=document.createElement('div');document.body.append(host);
afterEach(()=>{v.authorized=true;root?.unmount();root=undefined;vi.unstubAllEnvs();});
it('renders four readable groups, star route, ontology entry and existing high-frequency actions',()=>{
 vi.stubEnv('MODE','organization');vi.stubEnv('VITE_ZHIMAI_STUDIO_ORIGIN','https://ontology.humguard.com');initializeLanguage();
 root=createRoot(host);flushSync(()=>root!.render(<ManagedBoardSidebar/>));
 expect([...host.querySelectorAll('h2')].map(x=>x.textContent)).toEqual(['我的工作','业务协同','AI 能力','组织与治理']);
 expect(host.querySelector('a[href="/assistant"]')?.getAttribute('data-active')).toBe('true');
 expect(host.querySelector('a[href="/business-flows"]')?.getAttribute('data-active')).toBe('false');
 expect(host.querySelector('a[href="https://ontology.humguard.com"]')?.textContent).toBe('本体工作台');
 expect(host.querySelector('a[href="/organization"]')).toBeTruthy();
 expect(host.textContent).toContain('退出登录');
 expect(host.textContent?.match(/连接模型/g)).toHaveLength(1);
 const first=host.querySelector<HTMLButtonElement>('nav button')!;first.click();expect(v.newTask).toHaveBeenCalledOnce();
});

it('withholds the personal route until the selected organization is verified',()=>{
 v.authorized=false;
 root=createRoot(host);flushSync(()=>root!.render(<ManagedBoardSidebar/>));
 expect(host.querySelector('a[href="/assistant"]')).toBeNull();
 expect(host.querySelector('a[href="/business-flows"]')).toBeTruthy();
});
