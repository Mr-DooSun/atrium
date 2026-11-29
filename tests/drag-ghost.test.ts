import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
const source=readFileSync('client/panes/drag-ghost.ts','utf8');
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;
const exports: typeof import('../client/panes/drag-ghost.ts') = {} as never;
runInNewContext(js,{exports,require:()=>({}),Object,String,setTimeout,globalThis:{}});
const {ghostLook,GHOST_OFFSET}=exports;
test('the card sits just past the pointer and says what letting go would do',()=>{
 const over=ghostLook({x:100,y:200,overZone:true},false);
 assert.deepEqual({...over},{left:100+GHOST_OFFSET.x,top:200+GHOST_OFFSET.y,hint:'dropHere',active:true,opacity:1});
 const away=ghostLook({x:100,y:200,overZone:false},false);
 assert.equal(away.hint,'dropToPanes'); assert.equal(away.active,false); assert.equal(away.opacity,1);
 const back=ghostLook({x:100,y:200,overZone:false},true);
 assert.equal(back.hint,null); assert.equal(back.active,false); assert.ok(back.opacity<1);
 assert.equal(ghostLook({x:1,y:1,overZone:true},true).active,false);
});
