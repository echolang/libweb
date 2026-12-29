import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { app, counts, find, markup } from './dom.mjs';
import * as m from './dist/boundary_ui.js';

let failures = 0;
const test = async (name, run) => {
  try {
    await run();
    console.log(`ok   ${name}`);
  } catch (e) {
    failures++;
    console.log(`FAIL ${name}\n     ${String(e.stack).split('\n').slice(0, 8).join('\n     ')}`);
  }
};
const quietly = async (run) => {
  const { error } = console;
  const lines = [];
  console.error = (...line) => lines.push(line.join(' '));
  try { await run(); } finally { console.error = error; }
  return lines;
};
const page = (name, open, run) => test(name, async () => {
  assert.equal(open(), true);
  try {
    await run();
  } finally {
    m.close();
  }
  assert.equal(app.childNodes.length, 0, 'nodes left on the page');
});
const inserts = (run) => {
  counts.inserted = 0;
  run();
  return counts.inserted;
};
const rt = await m.default(await readFile(new URL('./dist/boundary_ui.wasm', import.meta.url)));

await page('a branch at the root is built, replaced and built again', m.switching, () => {
  assert.equal(markup(), '<form><input></input><button>0</button></form>');
  const form = find('form');
  const button = find('button');
  m.count(1);
  assert.equal(find('form'), form);
  assert.equal(button.textContent, '1');
  button.dispatchEvent(new Event('click'));
  assert.equal(m.clicks(), 1);
  m.turn(false);
  assert.equal(markup(), 'off 1');
  button.dispatchEvent(new Event('click'));
  assert.equal(m.clicks(), 1, 'a listener outlived its branch');
  m.count(2);
  assert.equal(markup(), 'off 2');
  assert.equal(button.textContent, '1', 'an effect outlived its branch');
  m.turn(true);
  assert.equal(markup(), '<form><input></input><button>2</button></form>');
  assert.notEqual(find('form'), form);
});

await page('rows of several nodes stay between their neighbours', m.nested, () => {
  const row = (w) => `<dt>${w}</dt>${w.endsWith('+') ? `<dd>${w[0]}</dd>` : ''}`;
  const check = (words) => {
    m.show(words);
    assert.equal(markup(), `<dl><h1></h1>${words.map(row).join('')}<hr></hr></dl>`);
  };
  check(['a', 'b+', 'c']);
  const a = find('dt');
  check(['c', 'b+', 'a+']);
  check(['b', 'a+', 'd+', 'c']);
  assert.ok(app.childNodes[0].childNodes.includes(a), 'a row was rebuilt');
  check([]);
  check(['x+', 'y+']);
  const before = m.wrote();
  check(['x+', 'y+']);
  assert.equal(m.wrote(), before, 'an equal item reran its row');
  check(['x+', 'y']);
  assert.equal(m.wrote(), before + 1);
});

await page('a moved range takes all its nodes, the others stay put', m.nested, () => {
  m.show(['a+', 'b+', 'c+', 'd+']);
  // comment, dt, (comment, dd, comment), comment
  assert.equal(inserts(() => m.show(['d+', 'a+', 'b+', 'c+'])), 6);
  // its branch is disposed first and takes the dd along
  assert.equal(inserts(() => m.show(['d+', 'a+', 'c+'])), 5, 'only the removed row travels, back to its fragment');
  assert.equal(inserts(() => m.show(['d+', 'a+', 'c+'])), 0);
});

await page('branches in branches around a list', m.deep, () => {
  m.show(['a', 'b']);
  assert.equal(markup(), '<i>a</i><i>b</i>');
  m.count(3);
  assert.equal(markup(), 'n 3');
  m.show(['b', 'c', 'a']);
  m.count(0);
  assert.equal(markup(), '<i>b</i><i>c</i><i>a</i>');
  m.turn(false);
  assert.equal(markup(), '');
  m.count(4);
  m.turn(true);
  assert.equal(markup(), 'n 4');
});

await page('a list follows a memo and moves as little as it can', m.filtered, () => {
  assert.equal(inserts(() => m.show(['a+', 'b', 'c+', 'd+'])), 3);
  assert.equal(markup(), '<ul><li>a+</li><li>c+</li><li>d+</li></ul>');
  assert.equal(inserts(() => m.show(['d+', 'a+', 'b', 'c+'])), 1);
  assert.equal(inserts(() => m.show(['d+', 'a+', 'b+', 'c+'])), 1);
  assert.equal(markup(), '<ul><li>d+</li><li>a+</li><li>b+</li><li>c+</li></ul>');
});

await test('items that share a key are all shown, and reported once', async () => {
  assert.equal(m.filtered(), true);
  const lines = await quietly(() => {
    m.show(['a1+', 'a2+', 'b+']);
    m.show(['a1+', 'b+', 'a2+', 'a3+']);
  });
  assert.equal(markup(), '<ul><li>a1+</li><li>b+</li><li>a2+</li><li>a3+</li></ul>');
  m.close();
  assert.equal(lines.length, 1);
  assert.match(lines[0], /key 'a'/);
});

await test('rows of one key survive growing, shrinking and moving', () => {
  assert.equal(m.filtered(), true);
  const list = (words) => `<ul>${words.map((w) => `<li>${w}</li>`).join('')}</ul>`;
  return quietly(() => {
    for (const words of [
      ['a1+', 'a2+', 'a3+', 'a4+'],
      ['b+', 'a1+', 'a2+', 'a3+', 'a4+'],
      ['a4+', 'b+', 'a3+'],
      ['c+', 'c1+', 'a1+', 'a2+', 'c2+', 'a3+'],
      [],
      ['a1+', 'a2+'],
    ]) {
      m.show(words);
      assert.equal(markup(), list(words));
      assert.equal(inserts(() => m.show(words)), 0, 'the same list moved a row');
    }
  }).finally(() => m.close());
});

await page('a view kept outside of its branch comes back up to date', m.kept, () => {
  assert.equal(markup(), '<b>kept</b>');
  const b = find('b');
  m.turn(false);
  assert.equal(markup(), '');
  m.count(1);
  m.turn(true);
  assert.equal(markup(), '<b>kept</b><u></u>');
  assert.equal(find('b'), b);
});

await page('svg elements are svg elements', m.drawing, () => {
  assert.ok(find('svg') instanceof SVGElement);
  assert.ok(find('circle') instanceof SVGElement);
  m.count(4);
  assert.equal(markup(), '<svg viewBox=0 0 9 9><circle r=4></circle></svg>');
  m.turn(false);
  assert.equal(find('circle').attributes.display, 'none');
  m.turn(true);
  assert.equal(find('circle').attributes.display, undefined);
  find('circle').dispatchEvent(new Event('click'));
  assert.equal(m.clicks(), 1);
});

const settle = async () => {
  for (let i = 0; i < 10; i++) {
    globalThis.gc();
    await new Promise((done) => setTimeout(done, 10));
  }
};
await test('every page gives everything back', async () => {
  for (const open of [m.switching, m.nested, m.deep, m.filtered, m.kept, m.drawing]) {
    await settle();
    const before = [rt.exports.__js_live(), rt.exports.__js_live_callbacks()];
    for (let i = 0; i < 50; i++) {
      open();
      m.show(['a+', 'b', 'c+']);
      m.show(['c+', 'd+', 'a']);
      m.turn(false);
      m.count(i);
      m.turn(true);
      m.close();
    }
    await settle();
    assert.deepEqual([rt.exports.__js_live(), rt.exports.__js_live_callbacks()], before, open.name);
  }
  assert.equal(app.childNodes.length, 0);
});

await test('one Echo object is one JS object', () => {
  const a = m.Pet.kept('rex');
  assert.equal(m.pet(), a);
  assert.equal(a.me(), a);
  const [x, other, y] = m.pets();
  assert.equal(x, a);
  assert.equal(y, a);
  assert.notEqual(other, a);
  assert.notEqual(new m.Pet('rex'), a);
  assert.equal(other.called(), 'other');
});
await test('a freed one comes back as a new object', async () => {
  const old = m.pet();
  old.free();
  old.free();
  assert.throws(() => old.called(), /already freed/);
  const again = m.pet();
  assert.notEqual(again, old);
  assert.equal(again.called(), 'rex');
  old.free();
  assert.equal(again.called(), 'rex');
  // a handle used again must not find the wrapper it had before
  again.free();
  const next = new m.Pet('next');
  assert.equal(next.called(), 'next');
  assert.equal(m.pet().called(), 'rex');
  next.free();
});
await test('a late finalizer leaves the new wrapper alone', async () => {
  await settle();
  for (let i = 0; i < 50; i++) {
    m.pet();
    await new Promise((done) => setTimeout(done, 0));
    // collected, and its finalizer waits for the next task
    globalThis.gc();
    const p = m.pet();
    await new Promise((done) => setTimeout(done, 5));
    assert.equal(p.called(), 'rex');
    assert.equal(m.pet(), p);
  }
  assert.equal(rt.dead, null);
});
await test('objects die once nobody holds them', async () => {
  m.letGo();
  await settle();
  const before = m.gone();
  for (let i = 0; i < 100; i++) new m.Pet('p');
  for (let i = 0; i < 100; i++) new m.Pet('p').free();
  await settle();
  assert.equal(m.gone() - before, 200);
  m.Pet.kept('last');
  m.letGo();
  await settle();
  assert.equal(m.gone() - before, 201);
});

console.log(failures === 0 ? 'boundary_ui: all passed' : `boundary_ui: ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
