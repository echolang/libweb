import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { app, counts } from './dom.mjs';
import { hooks } from './host.js';

const wasm = await readFile(new URL('./dist/boundary.wasm', import.meta.url));
let failures = 0;
const test = async (name, run) => {
  try {
    await run();
    console.log(`ok   ${name}`);
  } catch (e) {
    failures++;
    console.log(`FAIL ${name}\n     ${String(e.stack).split('\n').slice(0, 6).join('\n     ')}`);
  }
};
// a panic kills an instance, so a test that causes one loads its own
let copies = 0;
const fresh = async () => {
  const m = await import(`./dist/boundary.js?${++copies}`);
  return [m, await m.default(wasm)];
};
const quietly = async (run) => {
  const { error } = console;
  const lines = [];
  console.error = (...line) => lines.push(line);
  try { await run(); } finally { console.error = error; }
  return lines;
};

const m = await import('./dist/boundary.js');
let duringStart;
hooks.onStart = () => { duringStart ??= m.opts(8, 9); };
const [first, second] = await Promise.all([m.default(wasm), m.default(wasm)]);
const rt = first;

await test('init answers one instance', () => assert.equal(first, second));
await test('a host function can call exports during start', () => assert.equal(duringStart, '8,9'));
await test('a failed init can be retried', async () => {
  const other = await import(`./dist/boundary.js?retry`);
  await assert.rejects(other.default(new Uint8Array([1, 2, 3])));
  assert.equal((await other.default(wasm)).dead, null);
});

await test('unsigned numbers stay positive', () => {
  assert.equal(m.bigU32(), 4000000000);
  assert.equal(m.bigU64(), 18446744073709551615n);
  assert.equal(m.small(200), 200);
  m.hostPut();
  assert.deepEqual(hooks.seen, [4000000000, 18446744073709551615n]);
});
await test('optional arguments leave out from the end only', () => {
  assert.equal(m.opts(), '1,2');
  assert.equal(m.opts(5), '5,2');
  assert.equal(m.opts(5, undefined), '5,2');
  assert.throws(() => m.opts(undefined, 5), TypeError);
  assert.equal(m.sum(), 3);
  assert.equal(m.sum(5), 7);
  assert.throws(() => m.sum(undefined, 5), TypeError);
});
await test('a wrong enum is a TypeError and leaks no slot', () => {
  assert.equal(m.mode('second'), 'second');
  assert.throws(() => m.mode('typo'), TypeError);
  assert.equal(m.radius({}, { tag: 'circle', radius: 2 }), 2);
  assert.equal(m.radius({}, { tag: 'dot' }), 0);
  m.mode('first');
  const before = rt.exports.__js_live();
  for (let i = 0; i < 50; i++) assert.throws(() => m.radius({}, { tag: 'square' }), TypeError);
  assert.throws(() => m.radius({}, null), TypeError);
  m.mode('first');
  assert.equal(rt.exports.__js_live(), before);
});
await test('a class argument is checked', () => {
  assert.equal(m.unbox(new m.Box(4)), 4);
  assert.throws(() => m.unbox(new m.Bag()), TypeError);
  assert.throws(() => m.unbox(undefined), TypeError);
  assert.throws(() => m.load(Symbol('no number')), TypeError);
  assert.throws(() => m.load({ valueOf() { throw new RangeError('mine'); } }), RangeError);
  assert.equal(rt.dead, null);
  const gone = new m.Box(1);
  gone.free();
  gone.free();
  assert.throws(() => m.unbox(gone), /already freed/);
});
await test('a class without a written constructor can be made', () => assert.equal(new m.Bag().value(), 3));
await test('exports may be called load and init', () => assert.deepEqual([m.load(1), m.init(2)], [1, 2]));
await test('parameter names never meet the shim', () => assert.equal(m.hostPad(), 'a..'));
await test('text survives unchanged', () => {
  for (const s of ['', '\uFEFFabc', 'grüezi', '😀'.repeat(40), 'x'.repeat(100000)]) assert.equal(m.echoText(s), s);
});
// short ASCII is put together by hand, everything else by a TextDecoder
await test('short text survives at every length', () => {
  const ascii = 'abcdefghijklmnopqrstuvwxyz 0123456789\0';
  for (let n = 0; n <= ascii.length; n++) {
    const s = ascii.slice(ascii.length - n);
    assert.equal(m.echoText(s), s);
    assert.equal(m.echoText(`${s}é`), `${s}é`);
    assert.equal(m.echoText(`😀${s}`), `😀${s}`);
  }
});

await test('JS exceptions come back as values, ten thousand times', async () => {
  const live = rt.exports.__js_live();
  for (let i = 0; i < 10000; i++) {
    assert.match(m.setOn(undefined), /undefined/);
    assert.equal(m.asText(Object.create(null)), '[object Object]');
    assert.equal(m.hostTryBoom(), 'host threw');
  }
  assert.equal(m.setOn({}), 'set');
  assert.equal(rt.exports.__js_live(), live + 0);
  assert.equal(rt.dead, null);
});
await test('one with no result to go into ends the instance', async () => {
  for (const run of [
    (x) => x.hostBoom(),
    (x) => x.read({ get boom() { throw new Error('host threw'); } }, false),
  ]) {
    const [x, r] = await fresh();
    assert.throws(() => run(x), (e) => {
      assert.equal(e.name, 'EchoPanic');
      assert.match(e.message, /js::attempt.*host threw/);
      assert.equal(e.cause.message, 'host threw');
      return true;
    });
    assert.throws(() => x.opts(), /host threw/);
    assert.ok(r.dead);
  }
});
await test('js::attempt takes it instead', async () => {
  const lines = await quietly(() => {
    assert.equal(m.attempts(), 'threw,clean');
    assert.equal(m.attemptBoom(), 'host threw');
    assert.match(m.read(undefined, true), /undefined/);
    assert.equal(m.read({ get boom() { throw new Error('mine'); } }, true), 'mine');
    assert.equal(m.read({ get boom() { throw undefined; } }, true), 'undefined');
    assert.equal(m.read({ get boom() { throw { get message() { throw 1; } }; } }, true), '[object Object]');
    assert.equal(m.read({ boom: 1 }, true), 'nothing thrown');
  });
  assert.deepEqual(lines, []);
  assert.equal(rt.dead, null);
});

await test('arguments belong to their own call', async () => {
  assert.equal(m.nestedArgs(), 'outer');
  await quietly(async () => {
    const [x] = await fresh();
    assert.throws(() => x.lateArgs(), /js::Args: read after its call returned/);
  });
});
await test('a view is lent, a copy is kept', () => {
  let seen;
  assert.equal(m.lend((v) => { seen = [...v]; }), 'undefined');
  assert.deepEqual(seen, [1, 2, 3]);
  const mine = m.copied();
  assert.deepEqual(mine, new Float32Array([1, 2, 3]));
  assert.notEqual(mine.buffer, rt.exports.memory.buffer);
});
await test('an argument may call another export while it is read', () => {
  // the last result stays pinned until the next one
  m.mode('first');
  const live = rt.exports.__js_live();
  const pair = { get a() { return m.join({ a: 'x', b: 'y' }); }, get b() { m.echoText('zzz'); return 'B'; } };
  assert.equal(m.join(pair), 'x|y|B');
  assert.equal(m.join({ a: { toString: () => m.echoText('deep') }, b: 1 }), 'deep|1');
  // refused after the value was already written
  for (let i = 0; i < 50; i++) assert.throws(() => m.radius({}, { get tag() { m.echoText('zzz'); return 'square'; } }), TypeError);
  assert.equal(rt.exports.__js_live(), live);
});
await test('a list is as long as what was in it', () => {
  assert.equal(m.count(new Set(['a', 'b'])), 2);
  const list = ['a', { toString() { list.push('c'); return 'b'; } }];
  assert.equal(m.count(list), 3);
});

await test('a panic kills the instance', () => quietly(async () => {
  const [x, r] = await fresh();
  assert.throws(() => x.stop('kaputt'), /kaputt/);
  assert.equal(r.dead.name, 'EchoPanic');
  assert.throws(() => x.opts(), /kaputt/);
}));
await test('a trap kills it too', () => quietly(async () => {
  const [x, r] = await fresh();
  assert.throws(() => x.recurse(1), { name: 'EchoPanic' });
  assert.ok(r.dead.cause);
  assert.throws(() => x.opts(), { name: 'EchoPanic' });
}));
await test('a panic in a listener stops the code that dispatched', () => quietly(async () => {
  const [x, r] = await fresh();
  const target = new EventTarget();
  // the browser reports a listener's exception instead of throwing it
  target.dispatchEvent = function (event) {
    try { EventTarget.prototype.dispatchEvent.call({ __proto__: EventTarget.prototype }, event); } catch {}
    for (const fn of this.fns) { try { fn(event); } catch {} }
    return true;
  };
  target.fns = [];
  target.addEventListener = function (type, fn) { this.fns.push(fn); };
  x.listenAndDie(target);
  assert.throws(() => x.dispatch(target, new Event('ping')), /in a listener/);
  assert.ok(r.dead);
}));

const settle = async () => {
  for (let i = 0; i < 10; i++) {
    globalThis.gc();
    await new Promise((done) => setTimeout(done, 10));
  }
};
const held = async (run) => {
  await settle();
  const callbacks = rt.exports.__js_live_callbacks();
  const slots = rt.exports.__js_live();
  for (let i = 0; i < 100; i++) await run();
  await settle();
  return [rt.exports.__js_live_callbacks() - callbacks, rt.exports.__js_live() - slots];
};
await test('listeners are released', async () => {
  assert.deepEqual(await held(() => m.plainListener(new EventTarget())), [0, 0]);
  assert.deepEqual(await held(() => m.stoppedListener(new EventTarget())), [0, 0]);
  assert.deepEqual(await held(() => m.scopedListener(new EventTarget())), [0, 0]);
});
await test('a listener is on until stopped, and stopping twice is quiet', async () => {
  const log = [];
  const target = {
    addEventListener: (type) => log.push(`add ${type}`),
    removeEventListener: (type) => log.push(`remove ${type}`),
  };
  assert.deepEqual(await quietly(() => m.stopTwice(target)), []);
  assert.deepEqual(log, ['add ping', 'remove ping']);
});
await test('listening on something else is an error for js::attempt', async () => {
  const lines = await quietly(() => {
    assert.match(m.tryListen({}), /addEventListener/);
    assert.equal(m.tryListen(new EventTarget()), 'listening');
  });
  assert.deepEqual(lines, []);
  const [x] = await fresh();
  assert.throws(() => x.plainListener({}), /js::attempt.*addEventListener/);
});
// what a run leaves behind before any collector had a chance
const left = async (run) => {
  await settle();
  const before = rt.exports.__js_live_callbacks();
  await run();
  return rt.exports.__js_live_callbacks() - before;
};
const tick = (ms = 20) => new Promise((done) => setTimeout(done, ms));
await test('stopping frees the closure at once', async () => {
  const target = new EventTarget();
  assert.equal(await left(() => m.stoppedListener(target)), 0);
  assert.equal(await left(() => m.scopedListener(target)), 0);
  assert.equal(await left(() => m.stoppedFrames()), 0);
  assert.equal(await left(() => m.cancelledTimeout(() => {})), 0);
});
await test('a fired timeout frees its closure', async () => {
  assert.equal(await left(async () => { m.firedTimeout(); await tick(); }), 0);
});
await test('an interval can stop itself', async () => {
  let calls = 0;
  assert.equal(await left(async () => { m.selfStoppingInterval(() => { calls++; }); await tick(50); }), 0);
  assert.equal(calls, 2);
});
await test('a settled promise frees both of its closures', async () => {
  const told = [];
  const tell = (which, text) => told.push(`${which}: ${text}`);
  assert.equal(await left(async () => { m.follow(Promise.resolve('yes'), tell); await tick(); }), 0);
  assert.deepEqual(told.splice(0), ['both: yes', 'then: yes']);
  assert.equal(await left(async () => { m.follow(Promise.reject(new Error('no')), tell); await tick(); }), 0);
  assert.deepEqual(told.splice(0), ['both: no', 'passed on: no']);
});
await test('a promise nobody settles is left to the collector', async () => {
  assert.deepEqual(await held(() => m.follow(new Promise(() => {}), () => {})), [0, 0]);
});
await test('fetch frees everything, whatever happens', async () => {
  const real = globalThis.fetch;
  const got = [];
  const run = (fake) => left(async () => {
    globalThis.fetch = fake;
    m.fetchText('/x', (t) => got.push(t));
    await tick();
  });
  try {
    assert.equal(await run(async () => new Response('body')), 0);
    assert.equal(await run(async () => new Response('', { status: 404, statusText: 'Not Found' })), 0);
    assert.equal(await run(async () => { throw new Error('offline'); }), 0);
    assert.equal(await run(() => { throw new Error('no start'); }), 0);
    assert.equal(await run(async () => ({ ok: true, text: () => Promise.reject(new Error('cut off')) })), 0);
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual(got, ['body', 'HTTP 404 Not Found', 'network: offline', 'network: no start', 'body: cut off']);
});
await test('timers and frames are released', async () => {
  assert.deepEqual(await held(() => m.stoppedFrames()), [0, 0]);
  assert.deepEqual(await held(() => m.firedTimeout()), [0, 0]);
});
await test('a stopped timeout does not fire', async () => {
  let fired = false;
  m.cancelledTimeout(() => { fired = true; });
  await new Promise((done) => setTimeout(done, 20));
  assert.equal(fired, false);
});

await test('each moves as little as it can', () => {
  assert.equal(m.mount(), true);
  const list = app.childNodes[0];
  const shown = () => list.childNodes.map((n) => n.textContent);
  const inserts = (labels) => {
    counts.inserted = 0;
    m.show(labels);
    assert.deepEqual(shown(), labels);
    return counts.inserted;
  };
  assert.equal(inserts(['a', 'b', 'c', 'd']), 4);
  const b = list.childNodes[1];
  assert.equal(inserts(['a', 'b', 'c', 'd', 'e']), 1);
  assert.equal(inserts(['e', 'a', 'b', 'c', 'd']), 1);
  assert.equal(inserts(['a', 'b', 'c', 'd', 'e']), 1);
  assert.equal(inserts(['a', 'b', 'd', 'e']), 0);
  assert.equal(inserts(['a', 'b!', 'd', 'e']), 0);
  assert.equal(list.childNodes[1], b);
  inserts(['e', 'd', 'b', 'a']);
  assert.equal(inserts([]), 0);
  m.unmount();
  assert.equal(app.childNodes.length, 0);
});
await test('a mounted view gives everything back', async () => {
  assert.deepEqual(await held(() => {
    m.mount();
    m.show(['a', 'b', 'c']);
    m.show(['c', 'x']);
    m.unmount();
  }), [0, 0]);
});

console.log(failures === 0 ? 'boundary: all passed' : `boundary: ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
