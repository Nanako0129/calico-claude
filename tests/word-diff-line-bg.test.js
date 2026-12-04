const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");

const { patchWordDiffLineBackgrounds } = require("../patch-claude-display.ts");

// Trimmed from the real word-diff renderers: each part is pushed as
// e(o,{backgroundColor:X,children:text},key). Unchanged parts carry an
// undefined background, which the patch fills with the line's own colour.
const shapes = {
  "2.1.336": 'function Ye(i,d,n,t,s,a){let{type:f,i:l}=i;if(t)return null;let m=[];i.parts.forEach((P,J)=>{let p=!1,O;if(f==="add"){if(P.added)p=!0,O="diffAddedWord";else if(!P.removed)p=!0}else if(f==="remove"){if(P.removed)p=!0,O="diffRemovedWord";else if(!P.added)p=!0}if(!p)return;[P.value].forEach((N,z)=>{m.push(e(o,{backgroundColor:O,children:N},`part-${J}-${z}`))})});return m}function after(){}',
  "2.1.337": 'function Xe(t,i,r,n,d,u){let{type:f,i:l}=t;if(n)return null;let S=[],H=t.parts.filter((a)=>f==="add"?!a.removed:!a.added);H.map((a)=>a.value).forEach((a,O)=>{let v=H[O],G=v?.added?"diffAddedWord":v?.removed?"diffRemovedWord":void 0;[a].forEach((D,_)=>{S.push(e(o,{backgroundColor:G,children:D},`part-${O}-${_}`))})});return S}function after(){}',
};

for (const [version, source] of Object.entries(shapes)) {
  test(`${version}: unchanged word-diff parts get the line background`, () => {
    const result = patchWordDiffLineBackgrounds(source);
    assert.equal(result.candidates, 1);
    assert.equal(result.patched, 1);

    const context = { e: (_component, props) => props, o: null };
    vm.createContext(context);
    vm.runInContext(result.content, context);
    const render = context[source.slice(9, 11)];
    const parts = [
      { value: "same " },
      { value: "new", added: true },
      { value: "old", removed: true },
    ];
    const colours = (type) =>
      Array.from(render({ type, i: 1, parts }, 80, 0, false), (p) => p.backgroundColor);
    assert.deepEqual(colours("add"), ["diffAdded", "diffAddedWord"]);
    assert.deepEqual(colours("remove"), ["diffRemoved", "diffRemovedWord"]);

    // Unpatched, the unchanged part has no background at all.
    vm.runInContext(source, context);
    assert.equal(context[source.slice(9, 11)]({ type: "add", i: 1, parts }, 80, 0, false)[0].backgroundColor, undefined);
  });
}
