const group=(title,rows)=>({title,items:rows.map(([label,route,icon])=>({label,route,icon}))});
export const menu=[
  group('我的工作',[['工作总览','/dashboard','dashboard'],['星鳐','/business-flows?tab=collaboration&assistant=1','assistant'],['Inbox','/inbox','inbox'],['Chat','/chats','chat']]),
  group('业务协同',[['Tasks','/issues','tasks'],['Projects','/projects','projects'],['Goals','/goals','goals'],['业务流程','/business-flows','workflow'],['Routines','/routines','routines'],['Artifacts','/artifacts','artifacts']]),
  group('AI 能力',[['智能神经元','/agents','agents'],['Skills','/skills','skills'],['Plugins','/apps','plugins'],['连接模型','/company/settings/connections','model']]),
  group('组织与治理',[['组织管理','/organization','organization'],['活动记录','/activity','activity'],['用量与成本','/activity/costs','costs']]),
];
export function assistantSelected(search){const p=new URLSearchParams(search);return p.get('tab')==='collaboration'&&p.get('assistant')==='1';}
export function menuActive(route,pathname,search){
  if(!pathname.endsWith('/business-flows'))return undefined;
  if(route==='/business-flows')return !assistantSelected(search);
  if(route.startsWith('/business-flows?'))return assistantSelected(search);
  return undefined;
}
