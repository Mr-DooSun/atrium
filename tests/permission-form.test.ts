import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../client/panes/permission-form.ts';

const input = {questions:[
  {question:'Which DB?', header:'DB', options:[{label:'Postgres', description:'relational'},{label:'Mongo'}], multiSelect:false},
  {question:'Which extras?', header:'Extras', options:[{label:'Cache'},{label:'Queue'}], multiSelect:true, allowOther:true},
  {question:'Anything else?', header:'Notes', options:[], allowEmpty:true, placeholder:'optional'},
]};

test('parses question forms like Paseo and rejects malformed ones', () => {
  const qs = F.parseQuestions(input)!;
  assert.equal(qs.length, 3);
  assert.deepEqual(qs[0].options, [{label:'Postgres', description:'relational'},{label:'Mongo'}]);
  assert.equal(qs[1].allowOther, true); assert.equal(qs[2].placeholder, 'optional');
  assert.equal(F.parseQuestions({questions:[{question:'q', header:'h', options:[], isOther:true}]})![0].allowOther, true);
  for (const bad of [null, {}, {questions:[]}, {questions:[{question:'q'}]}, {questions:[{question:'q', header:'h', options:[{}]}]}, {questions:'x'}])
    assert.equal(F.parseQuestions(bad), null, JSON.stringify(bad));
});

test('answers, as Paseo builds them', () => {
  const qs = F.parseQuestions(input)!;
  let picks: F.Picks = [];
  assert.equal(F.allAnswered(qs, picks, []), false);
  picks = F.togglePick(picks, 0, 1, false);
  picks = F.togglePick(picks, 0, 0, false); // single choice: replaces
  picks = F.togglePick(picks, 1, 1, true);
  picks = F.togglePick(picks, 1, 0, true); // multi: click order kept
  assert.equal(F.isAnswered(qs[0], 0, picks, []), true);
  assert.equal(F.isAnswered(qs[2], 2, picks, []), true); // allowEmpty
  assert.equal(F.allAnswered(qs, picks, []), true);
  assert.deepEqual(F.buildAnswers(qs, picks, []), {DB:'Postgres', Extras:'Queue, Cache', Notes:''});
  assert.deepEqual(F.buildAnswers(qs, picks, [undefined, ' Search ', 'later']), {DB:'Postgres', Extras:'Queue, Cache, Search', Notes:'later'});
  const single = F.parseQuestions({questions:[{question:'q', header:'H', options:[{label:'A'}], allowOther:true}]})!;
  assert.deepEqual(F.buildAnswers(single, [new Set([0])], ['mine']), {H:'mine'});
  assert.deepEqual(F.buildAnswers(single, [new Set([0])], ['  ']), {H:'A'});
  assert.equal(F.isAnswered(single[0], 0, [], ['  ']), false);
  // Tapping the only pick of a single-choice question again clears it.
  assert.equal(F.togglePick([new Set([0])], 0, 0, false)[0]!.size, 0);
  const multiOff = F.togglePick([new Set([0, 1])], 0, 0, true); assert.deepEqual([...multiOff[0]!], [1]);
});

test('dismiss submits empty only for forms of optional free text', () => {
  assert.equal(F.submitEmptyOnDismiss(F.parseQuestions(input)!), false);
  assert.equal(F.submitEmptyOnDismiss(F.parseQuestions({questions:[{question:'q', header:'h', options:[], allowEmpty:true}]})!), true);
  assert.equal(F.submitEmptyOnDismiss([]), false);
});

test('actions, plans and summaries', () => {
  const labels = {allow:'Allow', deny:'Deny'};
  assert.deepEqual(F.requestActions(undefined, labels).map((a) => [a.id, a.behavior, a.variant]), [[null,'deny','secondary'],[null,'allow','primary']]);
  assert.deepEqual(F.requestActions([{id:'x', label:'Go', behavior:'allow'},{id:'n', label:'No', behavior:'deny', variant:'danger'},{id:'k', label:'Keep', behavior:'deny'}], labels).map((a) => a.variant), ['primary','danger','secondary']);
  assert.equal(F.planText({detail:{type:'plan', text:'# Plan'}}), '# Plan');
  assert.equal(F.planText({input:{plan:'p'}}), 'p'); assert.equal(F.planText({input:{plan:' '}}), null); assert.equal(F.planText({}), null);
  assert.equal(F.requestSummary({detail:{type:'shell', command:' rm -rf x '}}), 'rm -rf x');
  assert.equal(F.requestSummary({input:{file_path:'a.ts'}}), 'a.ts');
  assert.equal(F.requestSummary({description:' d '}), 'd'); assert.equal(F.requestSummary({}), null);
});
