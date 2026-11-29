import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupTools, groupToolNames, groupStatus } from '../client/panes/timeline.ts';
import type { ChatItem } from '../shared/chat/rpc.ts';
const tool=(id:string,toolName:string,status='completed'):ChatItem=>({id,seq:Number(id.replace(/\D/g,''))||0,kind:'tool',text:toolName,toolName,status});
const msg=(id:string):ChatItem=>({id,seq:0,kind:'assistant',text:'hi'});
test('runs of tool calls become groups keyed by their first call',()=>{
 const out=groupTools([msg('m1'),tool('t1','Bash'),tool('t2','Read'),msg('m2'),tool('t3','Edit'),tool('t4','Bash'),tool('t5','Bash')]);
 assert.deepEqual(out.map((e)=>e.id),['m1','group:t1','m2','group:t3']);
 assert.equal((out[3] as {items:ChatItem[]}).items.length,3);
 assert.deepEqual(groupTools([tool('t1','Bash'),msg('m')]).map((e)=>e.kind),['tool','assistant']);
 assert.deepEqual(groupTools([]),[]);
 assert.equal(groupTools([tool('a','x'),tool('b','y'),tool('c','z')],4).length,3);
});
test('group summaries: names in order, and the state that matters',()=>{
 assert.deepEqual(groupToolNames([tool('1','Bash'),tool('2','Read'),tool('3','Bash'),tool('4','Edit'),tool('5','Grep'),tool('6','Glob')]),{names:['Bash','Read','Edit','Grep'],more:1});
 assert.equal(groupStatus([tool('1','a','completed'),tool('2','b','running')]),'running');
 assert.equal(groupStatus([tool('1','a','failed'),tool('2','b','completed')]),'completed');
 assert.equal(groupStatus([tool('1','a','completed'),tool('2','b','failed')]),'failed');
 assert.equal(groupStatus([tool('1','a','completed'),tool('2','b','canceled')]),'canceled');
});
test('headings shrink for narrow panes, code blocks stay as they are',async()=>{
 const { demoteHeadings } = await import('../client/panes/timeline.ts');
 assert.equal(demoteHeadings('# A\ntext\n## B'),'### A\ntext\n#### B');
 assert.equal(demoteHeadings('##### deep\n###### deepest'),'###### deep\n###### deepest');
 assert.equal(demoteHeadings('```\n# not a heading\n```\n# real'),'```\n# not a heading\n```\n### real');
 assert.equal(demoteHeadings('~~~md\n# x\n```\n# y\n~~~\n# z',1),'~~~md\n# x\n```\n# y\n~~~\n## z');
 assert.equal(demoteHeadings('#hashtag\n  # indented'),'#hashtag\n  ### indented');
});
