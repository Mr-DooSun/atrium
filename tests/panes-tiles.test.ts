import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../client/panes/tiles.ts';
const L=(key:string):T.Tile=>({kind:'leaf',key});
const S=(dir:T.TileDir,children:T.Tile[],sizes?:number[]):T.Tile=>({kind:'split',dir,children,sizes:sizes??children.map(()=>1/children.length)});
const close=(a:readonly number[],b:number[])=>{assert.equal(a.length,b.length); a.forEach((x,i)=>assert.ok(Math.abs(x-b[i])<1e-9,`${a} vs ${b}`));};

test('append fills the row equally; the first pane is a leaf',()=>{
 let t=T.appendTile(null,'a'); assert.deepEqual(t,L('a'));
 t=T.appendTile(t,'b'); t=T.appendTile(t,'c');
 assert.equal(t.kind,'split'); assert.deepEqual(T.tileKeys(t),['a','b','c']); close((t as T.TileSplit).sizes,[1/3,1/3,1/3]);
 const col=S('col',[L('a'),L('b')]);
 const t2=T.appendTile(col,'c') as T.TileSplit; assert.equal(t2.dir,'row'); assert.deepEqual(T.tileKeys(t2),['a','b','c']);
});

test('insert splits the target in half on the given side, and joins a split of the same direction',()=>{
 // The picture: one big pane on the left, then a column, then a column of three.
 let t:T.Tile|null=T.appendTile(T.appendTile(T.appendTile(null,'a'),'b'),'c');
 t=T.insertTile(t,'d','c','bottom'); t=T.insertTile(t,'e','d','bottom');
 assert.deepEqual(T.tileKeys(t),['a','b','c','d','e']);
 const root=t as T.TileSplit; assert.equal(root.dir,'row'); const right=root.children[2] as T.TileSplit;
 assert.equal(right.dir,'col'); assert.deepEqual(T.tileKeys(right),['c','d','e']); close(right.sizes,[0.5,0.25,0.25]);
 const left=T.insertTile(L('a'),'z','a','left') as T.TileSplit; assert.deepEqual(T.tileKeys(left),['z','a']); assert.equal(left.dir,'row');
 const top=T.insertTile(L('a'),'z','a','top') as T.TileSplit; assert.deepEqual(T.tileKeys(top),['z','a']); assert.equal(top.dir,'col');
 // Into the row it already sits in: becomes a sibling, halving only the target's share.
 const row=T.insertTile(S('row',[L('a'),L('b')]),'z','b','right') as T.TileSplit; assert.deepEqual(T.tileKeys(row),['a','b','z']); close(row.sizes,[0.5,0.25,0.25]);
 assert.deepEqual(T.tileKeys(T.insertTile(L('a'),'z','missing','left')),['a','z']);
});

test('remove gives the space to the siblings and collapses what is left',()=>{
 const t=S('row',[L('a'),S('col',[L('b'),L('c')])],[0.5,0.5]);
 const r=T.removeTile(t,'c') as T.TileSplit; assert.equal(r.dir,'row'); assert.deepEqual(r.children,[L('a'),L('b')]);
 assert.deepEqual(T.removeTile(r,'a'),L('b')); assert.equal(T.removeTile(L('a'),'a'),null);
 // The space goes to the neighbor: before it, or after it for the first.
 const first=T.removeTile(S('row',[L('a'),L('b'),L('c')],[0.5,0.25,0.25]),'a') as T.TileSplit; close(first.sizes,[0.75,0.25]);
 const mid=T.removeTile(S('row',[L('a'),L('b'),L('c')],[0.25,0.25,0.5]),'b') as T.TileSplit; close(mid.sizes,[0.5,0.5]);
 // Split a pane, close the new one: the old one gets its whole place back.
 const base=S('row',[L('g'),S('col',[L('a'),L('b')])],[0.5,0.5]);
 const back=T.reconcileTiles(T.insertTile(base,'e','g','right'),['g','a','b']);
 assert.deepEqual(back,base);
});

test('normalize flattens same-direction splits and fixes shares',()=>{
 const t=T.normalizeTile(S('row',[L('a'),S('row',[L('b'),L('c')],[1,3])],[0.5,0.5])) as T.TileSplit;
 assert.deepEqual(T.tileKeys(t),['a','b','c']); close(t.sizes,[0.5,0.125,0.375]);
 close(T.normalizeSizes([0,-1],2),[0.5,0.5]); close(T.normalizeSizes([2,2],2),[0.5,0.5]); close(T.normalizeSizes([1],2),[0.5,0.5]);
 assert.equal(T.normalizeTile(S('row',[])),null);
});

test('move takes a pane out and splits the target with it',()=>{
 const t=T.moveTile(S('row',[L('a'),L('b'),L('c')]),'a','c','bottom') as T.TileSplit;
 assert.deepEqual(T.tileKeys(t),['b','c','a']); assert.equal((t.children[1] as T.TileSplit).dir,'col');
 const same=S('row',[L('a'),L('b')]); assert.equal(T.moveTile(same,'a','a','left'),same); assert.equal(T.moveTile(same,'x','a','left'),same);
});

test('reconcile drops closed panes and duplicates, puts sub-agents below their parent in order',()=>{
 const parent=(k:string)=>({c1:'p',c2:'p',g:'c1'} as Record<string,string>)[k]??null;
 let t=T.reconcileTiles(null,['p','x','c1','c2'],parent);
 assert.deepEqual(T.tileKeys(t),['p','c1','c2','x']);
 const root=t as T.TileSplit; assert.equal(root.dir,'row'); assert.equal((root.children[0] as T.TileSplit).dir,'col');
 t=T.reconcileTiles(t,['p','c2','x','g'],parent); // c1 closed: g's nearest ancestor on screen is p
 assert.deepEqual(T.tileKeys(t),['p','g','c2','x']);
 assert.deepEqual(T.tileKeys(T.reconcileTiles(S('row',[L('a'),L('a'),L('b')]),['a','b'])),['a','b']);
 assert.equal(T.reconcileTiles(L('a'),[]),null);
 const loop=(k:string)=>k==='a'?'b':'a'; assert.deepEqual(T.tileKeys(T.reconcileTiles(null,['a','b'],loop)),['a','b']);
});

test('layout fills the area with gaps and lists dividers',()=>{
 const t=S('row',[L('a'),S('col',[L('b'),L('c')])],[0.5,0.5]);
 const {rects,dividers}=T.layoutTiles(t,{x:0,y:0,width:1010,height:510},10);
 assert.deepEqual(rects.get('a'),{x:0,y:0,width:500,height:510});
 assert.deepEqual(rects.get('b'),{x:510,y:0,width:500,height:250});
 assert.deepEqual(rects.get('c'),{x:510,y:260,width:500,height:250});
 assert.equal(dividers.length,2);
 assert.deepEqual(dividers[0],{path:[],index:0,dir:'row',rect:{x:500,y:0,width:10,height:510},span:1000});
 assert.deepEqual(dividers[1],{path:[1],index:0,dir:'col',rect:{x:510,y:250,width:500,height:10},span:500});
 assert.equal(T.layoutTiles(null,{x:0,y:0,width:1,height:1},10).rects.size,0);
});

test('dividers move two neighbors only and respect the minimum',()=>{
 close(T.dragDivider([0.5,0.5],0,-10000,1000,100,300),[0.1,0.9]);
 close(T.dragDivider([0.5,0.5],0,10000,1000,100,300),[0.7,0.3]);
 // Already below the minimum: it may stay there, but not shrink further.
 close(T.dragDivider([0.05,0.95],0,-10,1000,100),[0.05,0.95]);
 close(T.dragDivider([0.05,0.95],0,10,1000,100),[0.06,0.94]);
 const nested=S('col',[L('a'),S('row',[L('b'),L('c')])]);
 assert.equal(T.minTileSize(nested,'row',10,100,50),210); assert.equal(T.minTileSize(nested,'col',10,100,50),110);
 close(T.dragDivider([0.5,0.25,0.25],0,100,1000,100),[0.6,0.15,0.25]);
 close(T.dragDivider([0.5,0.5],0,-10000,1000,100),[0.1,0.9]);
 close(T.dragDivider([0.5,0.5],0,10000,1000,100),[0.9,0.1]);
 close(T.dragDivider([0.5,0.5],3,10,1000,100),[0.5,0.5]);
 const t=S('row',[L('a'),S('col',[L('b'),L('c')])]);
 const next=T.setSplitSizes(t,[1],[3,1]); close(T.splitAt(next,[1])!.sizes,[0.75,0.25]);
 assert.equal(T.splitAt(t,[0]),null);
});

test('drop side is the nearest edge; halves and minimum sizes',()=>{
 const r={x:100,y:100,width:400,height:200};
 assert.equal(T.dropSide(r,110,200),'left'); assert.equal(T.dropSide(r,490,200),'right');
 assert.equal(T.dropSide(r,300,105),'top'); assert.equal(T.dropSide(r,300,295),'bottom');
 assert.deepEqual(T.sideRect(r,'right',10),{x:305,y:100,width:195,height:200});
 assert.deepEqual(T.sideRect(r,'bottom',10),{x:100,y:205,width:400,height:95});
 assert.equal(T.canSplit({x:0,y:0,width:450,height:400},'left',10),true);
 assert.equal(T.canSplit({x:0,y:0,width:440,height:400},'left',10),false);
 assert.equal(T.canSplit({x:0,y:0,width:600,height:290},'top',10),true);
 assert.equal(T.canSplit({x:0,y:0,width:600,height:280},'top',10),false);
 assert.equal(T.canSplit({x:0,y:0,width:600,height:400},'left',10,300,100),false);
 const rects=new Map([['a',{x:0,y:0,width:100,height:100}],['b',{x:110,y:0,width:100,height:100}]]);
 assert.equal(T.tileAt(rects,50,50),'a'); assert.equal(T.tileAt(rects,107,50),'b'); assert.equal(T.tileAt(new Map(),0,0),null);
});

test('serialize and parse round-trip; bad input is null or repaired',()=>{
 const t=S('row',[L('a'),S('col',[L('b'),L('c')],[0.25,0.75])],[0.4,0.6]);
 assert.deepEqual(T.parseTiles(T.serializeTiles(t)),t);
 assert.equal(T.serializeTiles(null),'null'); assert.equal(T.parseTiles('null'),null);
 for(const bad of [undefined,'','{','42','["diag",[],[]]','[1,2]']) assert.equal(T.parseTiles(bad as string),null);
 assert.deepEqual(T.parseTiles('["row",["a",7,""],[1,1,1]]'),L('a'));
 assert.deepEqual(T.parseTiles('["row",["a","b"],["x",1]]'),S('row',[L('a'),L('b')],[0.5,0.5]));
 let deep:unknown='a'; for(let i=0;i<40;i++) deep=['row',[deep,'b'+i],[1,1]];
 assert.equal(T.parseTiles(JSON.stringify(deep)) === null || T.tileKeys(T.parseTiles(JSON.stringify(deep))).length>0,true);
});
