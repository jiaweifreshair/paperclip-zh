import test from 'node:test';
import assert from 'node:assert/strict';
import { menu, assistantSelected, menuActive } from './managed-menu.mjs';
test('four groups preserve every existing route and group high-frequency work',()=>{
  assert.deepEqual(menu.map(x=>x.title),['我的工作','业务协同','AI 能力','组织与治理']);
  const routes=menu.flatMap(g=>g.items.map(i=>i.route));
  for(const path of ['/dashboard','/chats','/issues','/inbox','/business-flows','/projects','/goals','/routines','/artifacts','/agents','/skills','/apps','/activity','/activity/costs','/organization'])assert(routes.includes(path),path);
  assert.equal(new Set(routes).size,routes.length);
  assert.equal(menu[0].items[1].label,'星鳐');
});
test('assistant deep link distinguishes active item from workflow and ignores unrelated parameters',()=>{
  assert(assistantSelected('?tab=collaboration&assistant=1'));
  assert(!assistantSelected('?tab=cases&assistant=1'));
  assert(menuActive('/business-flows?tab=collaboration&assistant=1','/ZM/business-flows','?tab=collaboration&assistant=1'));
  assert(!menuActive('/business-flows','/ZM/business-flows','?tab=collaboration&assistant=1'));
});
