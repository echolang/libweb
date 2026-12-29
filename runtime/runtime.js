// libweb runtime: the JS half of the boundary.
//
// Echo owns slot ids and refcounts. This side keeps `heap`, a plain array
// indexed by those ids, fills the slot an import was handed as `out`, and
// empties it on `js_drop`. Strings cross as UTF-8 (ptr, len). Callbacks are
// JS functions that call the one export `__js_call`.
//
// It also carries a browser `wasi_snapshot_preview1`, so stdout and stderr go
// to the console, clocks and randomness work, and `die` becomes an
// `EchoPanic` thrown out of whatever export was running.

// What generated code relies on: the shapes in docs/abi.md, the helpers exported
// here and the methods of the writer, the reader and `glue`. Bump it with any
// change to those. ecoweb reads this line and refuses a number it was not
// built for.
export const ABI = 1;

const RESERVED = 8;
const ENOSYS = 52;
const EBADF = 8;

export class EchoPanic extends Error {
  constructor(message, code, options) {
    super(message || `echo exited with code ${code}`, options);
    this.name = 'EchoPanic';
    this.code = code;
  }
}

// A typed failure an Echo export returned, `result<T, E>` or `status<E>`. The
// generated glue throws it with `value` decoded from `E`.
export class EchoError extends Error {
  constructor(where, value) {
    const tag = value && typeof value === 'object' && 'tag' in value ? value.tag : value;
    super(`${where} failed: ${typeof tag === 'string' ? tag : JSON.stringify(value)}`);
    this.name = 'EchoError';
    this.value = value;
  }
}

// What generated glue checks before it encodes anything. A wrong argument is a
// TypeError in the caller, never a different value in Echo.

// how many trailing optional arguments were given; a hole has no meaning in
// Echo, where a default can only be left out from the end
export function countPresent(where, args) {
  let n = args.length;
  while (n > 0 && args[n - 1] === undefined) n--;
  for (let i = 0; i < n; i++) {
    if (args[i] === undefined) {
      throw new TypeError(`${where}: optional arguments can only be left out from the end`);
    }
  }
  return n;
}

export function caseIndex(names, name, type) {
  const at = names.indexOf(name);
  if (at === -1) throw new TypeError(`${String(name)} is not a ${type}; use ${names.join(', ')}`);
  return at;
}

export function handleOf(type, value) {
  if (!(value instanceof type)) throw new TypeError(`expected a ${type.name}`);
  if (!value.__h) throw new Error(`${type.name} was already freed`);
  return value.__h;
}

class Exit {
  constructor(code) {
    this.code = code;
  }
}

// js::view element kinds, in the order of `js::ViewKind`
const VIEWS = [Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array];

const KIND = {
  undefined: 0,
  null: 1,
  boolean: 2,
  number: 3,
  string: 4,
  object: 5,
  function: 6,
  symbol: 7,
  bigint: 8,
};

export function createRuntime() {
  const heap = new Array(RESERVED).fill(undefined);
  heap[1] = null;
  heap[2] = true;
  heap[3] = false;
  heap[4] = globalThis;
  heap[5] = globalThis.document;

  let exports = null;
  let memory = null;
  let bytes = null;
  let view = null;
  let dead = null;
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  const encoder = new TextEncoder();
  // calls into Echo closures under way, by the id Echo names them with
  const frames = new Map();
  let lastFrame = 0;
  // a write may end in the middle of a character, so each stream keeps state
  const streams = [1, 2].map(() => new TextDecoder('utf-8', { ignoreBOM: true }));
  const stderr = [];
  const stdout = [];
  // stderr lines of the export call in flight, the message of a panic
  const recent = [];
  let depth = 0;

  // open `js::attempt` calls, innermost last; each keeps its first exception
  const attempts = [];
  // the exception of a fallible import, until Echo takes it right after
  let thrown = undefined;

  const fresh = () => {
    // a callback died while a DOM call was dispatching it: stop the frames
    // underneath too, they must not keep running a dead instance
    if (dead !== null) throw dead;
    // growing the memory detaches the old buffer, which empties its views; that
    // is cheaper to ask than `memory.buffer`
    if (bytes === null || bytes.length === 0) {
      bytes = new Uint8Array(memory.buffer);
      view = new DataView(memory.buffer);
    }
  };
  const u8 = () => (fresh(), bytes);
  const dv = () => (fresh(), view);
  // most strings that cross are short ASCII (tags, attribute names, class
  // names); building those by hand beats a TextDecoder call per string. Eight
  // characters at a time, because every `+=` leaves a string to collect
  const ascii = (b, at, n) => {
    let i = 0;
    let out = '';
    for (; i + 8 <= n; i += 8) {
      const o = at + i;
      out += String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3], b[o + 4], b[o + 5], b[o + 6], b[o + 7]);
    }
    const o = at + i;
    switch (n - i) {
      case 1: return out + String.fromCharCode(b[o]);
      case 2: return out + String.fromCharCode(b[o], b[o + 1]);
      case 3: return out + String.fromCharCode(b[o], b[o + 1], b[o + 2]);
      case 4: return out + String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
      case 5: return out + String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3], b[o + 4]);
      case 6: return out + String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3], b[o + 4], b[o + 5]);
      case 7: return out + String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3], b[o + 4], b[o + 5], b[o + 6]);
      default: return out;
    }
  };
  const text = (ptr, len) => {
    const at = ptr >>> 0;
    const n = len >>> 0;
    const b = u8();
    if (n <= 32) {
      let bits = 0;
      for (let i = 0; i < n; i++) bits |= b[at + i];
      if (bits > 127) return decoder.decode(b.subarray(at, at + n));
      return ascii(b, at, n);
    }
    return decoder.decode(b.subarray(at, at + n));
  };
  const list = (ptr, count) => {
    const out = new Array(count);
    const d = dv();
    for (let i = 0; i < count; i++) {
      out[i] = heap[d.getUint32((ptr >>> 0) + i * 4, true)];
    }
    return out;
  };
  const settle = (out, run) => {
    try {
      const value = run();
      if (dead !== null) throw dead;
      heap[out] = value;
      return 0;
    } catch (e) {
      if (dead !== null) throw dead;
      heap[out] = e;
      return 1;
    }
  };
  // No exception may unwind through Echo frames: it would skip destructors
  // and leave the stack pointer moved. Every import that can throw goes
  // through `settle`, `fail` or `swallow`.
  const fail = (e) => {
    if (dead !== null) throw dead;
    thrown = e;
    // a flag on the Echo side, so a call that works costs no second crossing
    exports.__js_fail();
    return 0;
  };
  const swallow = (e) => {
    if (dead !== null) throw dead;
    const open = attempts[attempts.length - 1];
    if (open === undefined) {
      // nothing in Echo can hear of it, and the zero value would be a lie the
      // program goes on with
      dead = new EchoPanic(`a JS call threw and has no result to say so; wrap it in js::attempt to handle it: ${stringify(e)}`, 128, { cause: e });
      throw dead;
    }
    if (!open.threw) {
      open.threw = true;
      open.error = e;
    }
    return 0;
  };
  // a declaration, `swallow` above needs it
  function stringify(v) {
    try {
      return String(v);
    } catch {
      try {
        return Object.prototype.toString.call(v);
      } catch {
        return '[object]';
      }
    }
  }
  // `error.message`, or the thrown thing itself as text; never throws
  const messageOf = (v) => {
    try {
      const message = v?.message;
      if (typeof message === 'string') return message;
    } catch {
      // a getter that throws says as much as none
    }
    return stringify(v);
  };
  // `String(v)` in memory Echo frees, see `js::Text`
  const give = (v, lenPtr) => {
    const encoded = encoder.encode(stringify(v));
    const ptr = exports.__js_alloc(encoded.length) >>> 0;
    u8().set(encoded, ptr);
    dv().setUint32(lenPtr >>> 0, encoded.length, true);
    return ptr;
  };
  const kindOf = (v) => {
    if (v === null) return KIND.null;
    return KIND[typeof v] ?? KIND.object;
  };

  // the backup for callbacks nobody released; Echo ignores one it already
  // dropped, the generation is an old one then
  const registry = new FinalizationRegistry(({ slot, generation }) => {
    if (dead === null) guard(() => exports.__js_drop_callback(slot, generation));
  });

  // what the wasm module imports as "js", one entry per extern in
  // src/host/wasm.eco
  const js = {
    js_drop(id) {
      if (dead !== null) throw dead;
      heap[id] = undefined;
    },
    js_string(out, ptr, len) {
      heap[out] = text(ptr, len);
    },
    js_number(out, value) {
      heap[out] = value;
    },
    js_object(out) {
      heap[out] = {};
    },
    js_array(out) {
      heap[out] = [];
    },
    js_get(out, target, ptr, len) {
      try {
        heap[out] = heap[target][text(ptr, len)];
      } catch (e) {
        heap[out] = undefined;
        swallow(e);
      }
    },
    js_get_index(out, target, index) {
      try {
        heap[out] = heap[target][index >>> 0];
      } catch (e) {
        heap[out] = undefined;
        swallow(e);
      }
    },
    js_set(target, ptr, len, value) {
      try {
        heap[target][text(ptr, len)] = heap[value];
      } catch (e) {
        fail(e);
      }
    },
    js_set_index(target, index, value) {
      try {
        heap[target][index >>> 0] = heap[value];
      } catch (e) {
        fail(e);
      }
    },
    js_call(out, target, ptr, len, args, argc) {
      return settle(out, () => {
        const self = heap[target];
        return self[text(ptr, len)](...list(args, argc));
      });
    },
    js_apply(out, fn, self, args, argc) {
      return settle(out, () => Reflect.apply(heap[fn], heap[self], list(args, argc)));
    },
    js_construct(out, ctor, args, argc) {
      return settle(out, () => Reflect.construct(heap[ctor], list(args, argc)));
    },
    js_kind(id) {
      return kindOf(heap[id]);
    },
    js_to_number(id) {
      return typeof heap[id] === 'number' ? heap[id] : NaN;
    },
    js_truthy(id) {
      return heap[id] ? 1 : 0;
    },
    js_to_string(id, lenPtr) {
      return give(heap[id], lenPtr);
    },
    js_equals(a, b) {
      return heap[a] === heap[b] ? 1 : 0;
    },
    js_instanceof(value, ctor) {
      try {
        return heap[value] instanceof heap[ctor] ? 1 : 0;
      } catch (e) {
        return swallow(e);
      }
    },
    js_callback(out, slot, generation) {
      const fn = function (...args) {
        if (dead !== null) throw dead;
        const id = lastFrame = (lastFrame + 1) >>> 0;
        const frame = { args, ret: undefined };
        frames.set(id, frame);
        try {
          guard(() => exports.__js_call(slot, generation, id, args.length));
        } finally {
          frames.delete(id);
        }
        return frame.ret;
      };
      registry.register(fn, { slot, generation });
      heap[out] = fn;
    },
    js_arg(out, id, index) {
      const frame = frames.get(id >>> 0);
      if (frame === undefined) return 0;
      heap[out] = frame.args[index];
      return 1;
    },
    js_return(id, value) {
      frames.get(id >>> 0).ret = heap[value];
    },
    js_byte_length(id) {
      const v = heap[id];
      if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return v.byteLength;
      return -1;
    },
    js_copy_bytes(id, ptr, len) {
      const v = heap[id];
      // detached or resized since js_byte_length: copy what is still there
      let src;
      try {
        src = v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
      } catch {
        return;
      }
      u8().set(src.subarray(0, len >>> 0), ptr >>> 0);
    },
    js_thrown(out) {
      heap[out] = thrown;
      thrown = undefined;
    },
    js_attempt() {
      attempts.push({ threw: false, error: undefined });
    },
    js_attempted(out) {
      const { threw, error } = attempts.pop();
      heap[out] = error;
      return threw ? 1 : 0;
    },
    js_report(id) {
      console.error(heap[id]);
    },
    js_unhandled(id) {
      swallow(heap[id]);
    },
    js_message(id, lenPtr) {
      return give(messageOf(heap[id]), lenPtr);
    },
    js_view(out, kind, ptr, count) {
      heap[out] = new VIEWS[kind](memory.buffer, ptr >>> 0, count >>> 0);
    },
    js_copy(out, kind, ptr, count) {
      heap[out] = new VIEWS[kind](memory.buffer, ptr >>> 0, count >>> 0).slice();
    },
  };

  const flush = (lines, sink) => {
    if (lines.length === 0) return;
    sink(lines.join(''));
    lines.length = 0;
  };

  // enough of wasi preview 1 for the Echo stdlib in a page
  const wasi = {
    fd_write(fd, iovs, iovsLen, written) {
      const d = dv();
      let total = 0;
      const into = fd === 2 ? stderr : stdout;
      for (let i = 0; i < iovsLen; i++) {
        const ptr = d.getUint32((iovs >>> 0) + i * 8, true);
        const len = d.getUint32((iovs >>> 0) + i * 8 + 4, true);
        let chunk = streams[fd === 2 ? 1 : 0].decode(u8().slice(ptr, ptr + len), { stream: true });
        total += len;
        let nl;
        while ((nl = chunk.indexOf('\n')) !== -1) {
          into.push(chunk.slice(0, nl));
          if (fd === 2) recent.push(into.join(''));
          flush(into, fd === 2 ? console.error : console.log);
          chunk = chunk.slice(nl + 1);
        }
        if (chunk) into.push(chunk);
      }
      d.setUint32(written >>> 0, total, true);
      return 0;
    },
    clock_time_get(id, precision, out) {
      const ns = id === 0
        ? BigInt(Date.now()) * 1000000n
        : BigInt(Math.round(performance.now() * 1e6));
      dv().setBigUint64(out >>> 0, ns, true);
      return 0;
    },
    clock_res_get(id, out) {
      dv().setBigUint64(out >>> 0, 1000n, true);
      return 0;
    },
    random_get(ptr, len) {
      const target = u8().subarray(ptr >>> 0, (ptr >>> 0) + (len >>> 0));
      for (let i = 0; i < target.length; i += 65536) {
        crypto.getRandomValues(target.subarray(i, Math.min(i + 65536, target.length)));
      }
      return 0;
    },
    environ_sizes_get(count, size) {
      dv().setUint32(count >>> 0, 0, true);
      dv().setUint32(size >>> 0, 0, true);
      return 0;
    },
    environ_get() {
      return 0;
    },
    args_sizes_get(count, size) {
      dv().setUint32(count >>> 0, 0, true);
      dv().setUint32(size >>> 0, 0, true);
      return 0;
    },
    args_get() {
      return 0;
    },
    fd_prestat_get() {
      return EBADF;
    },
    fd_prestat_dir_name() {
      return EBADF;
    },
    fd_fdstat_get(fd, out) {
      if (fd > 2) return EBADF;
      dv().setUint8(out >>> 0, 2);
      return 0;
    },
    sched_yield() {
      return 0;
    },
    proc_exit(code) {
      throw new Exit(code);
    },
  };

  // every export call goes through here, so a `die` poisons the instance
  // instead of leaving it half way through some Echo state
  const guard = (run) => {
    if (dead !== null) throw dead;
    if (depth === 0) recent.length = 0;
    depth++;
    try {
      return run();
    } catch (e) {
      if (e instanceof Exit) {
        flush(stdout, console.log);
        if (stderr.length > 0) recent.push(stderr.join(''));
        stderr.length = 0;
        dead = new EchoPanic(recent.join('\n'), e.code);
        throw dead;
      }
      // Imports never let an exception through, so whatever arrives here has
      // already torn down Echo frames: a trap, a stack overflow, or a panic
      // from further in. The instance cannot be trusted after any of them.
      dead ??= e instanceof EchoPanic ? e : new EchoPanic(`echo stopped: ${e}`, 128, { cause: e });
      throw dead;
    } finally {
      depth--;
    }
  };

  // The JS end of `js::Wire`. Encoding runs the caller's code, getters and
  // `toString`, and that may call another export. So every call has a writer
  // of its own, and owns nothing in Echo until `finish`: one that was refused
  // half way through is simply forgotten.
  const idle = [];
  class Writer {
    buf = new Uint8Array(256);
    dv = new DataView(this.buf.buffer);
    len = 0;
    // JS values on their way in, and where in `buf` their slot goes
    values = [];

    room(n) {
      if (this.len + n <= this.buf.length) return;
      let size = this.buf.length * 2;
      while (size < this.len + n) size *= 2;
      const next = new Uint8Array(size);
      next.set(this.buf.subarray(0, this.len));
      this.buf = next;
      this.dv = new DataView(next.buffer);
    }
    u8(v) { this.room(1); this.buf[this.len++] = v; }
    i8(v) { this.room(1); this.dv.setInt8(this.len, v); this.len += 1; }
    u16(v) { this.room(2); this.dv.setUint16(this.len, v, true); this.len += 2; }
    i16(v) { this.room(2); this.dv.setInt16(this.len, v, true); this.len += 2; }
    u32(v) { this.room(4); this.dv.setUint32(this.len, v >>> 0, true); this.len += 4; }
    i32(v) { this.room(4); this.dv.setInt32(this.len, v, true); this.len += 4; }
    u64(v) { this.room(8); this.dv.setBigUint64(this.len, BigInt(v), true); this.len += 8; }
    i64(v) { this.room(8); this.dv.setBigInt64(this.len, BigInt(v), true); this.len += 8; }
    f32(v) { this.room(4); this.dv.setFloat32(this.len, v, true); this.len += 4; }
    f64(v) { this.room(8); this.dv.setFloat64(this.len, v, true); this.len += 8; }
    bool(v) { this.u8(v ? 1 : 0); }
    size(v) { this.u32(v); }
    str(v) {
      const s = String(v);
      this.room(4 + s.length * 3);
      const { written } = encoder.encodeInto(s, this.buf.subarray(this.len + 4));
      this.dv.setUint32(this.len, written, true);
      this.len += 4 + written;
    }
    value(v) {
      this.values.push({ at: this.len, v });
      this.u32(0);
    }
    opt(v, put) {
      if (v === null || v === undefined) {
        this.u8(0);
      } else {
        this.u8(1);
        put(v);
      }
    }
    list(v, put) {
      // counted while walking: a getter may change the array under us
      const at = this.len;
      this.u32(0);
      let n = 0;
      for (const item of v) {
        put(item);
        n++;
      }
      this.dv.setUint32(at, n, true);
    }
    // copy into the wasm wire and answer the byte count the export takes; no
    // code of the caller runs between this and the call
    finish() {
      for (const { at, v } of this.values) {
        const id = guard(() => exports.__js_slot()) >>> 0;
        heap[id] = v;
        this.dv.setUint32(at, id, true);
      }
      this.values.length = 0;
      const size = this.len;
      const ptr = guard(() => exports.__js_wire(size)) >>> 0;
      u8().set(this.buf.subarray(0, size), ptr);
      this.len = 0;
      idle.push(this);
      return size;
    }
  }

  const reader = {
    pos: 0,
    view: null,
    begin() {
      this.pos = exports.__js_wire(0) >>> 0;
      this.view = dv();
      return this;
    },
    u8() { return this.view.getUint8(this.pos++); },
    i8() { return this.view.getInt8(this.pos++); },
    u16() { const v = this.view.getUint16(this.pos, true); this.pos += 2; return v; },
    i16() { const v = this.view.getInt16(this.pos, true); this.pos += 2; return v; },
    u32() { const v = this.view.getUint32(this.pos, true); this.pos += 4; return v; },
    i32() { const v = this.view.getInt32(this.pos, true); this.pos += 4; return v; },
    u64() { const v = this.view.getBigUint64(this.pos, true); this.pos += 8; return v; },
    i64() { const v = this.view.getBigInt64(this.pos, true); this.pos += 8; return v; },
    f32() { const v = this.view.getFloat32(this.pos, true); this.pos += 4; return v; },
    f64() { const v = this.view.getFloat64(this.pos, true); this.pos += 8; return v; },
    bool() { return this.u8() !== 0; },
    size() { return this.u32(); },
    str() {
      const n = this.u32();
      const s = text(this.pos, n);
      this.pos += n;
      return s;
    },
    value() { return heap[this.u32()]; },
    opt(get) { return this.u8() ? get() : null; },
    list(get) {
      const n = this.u32();
      const out = new Array(n);
      for (let i = 0; i < n; i++) out[i] = get();
      return out;
    },
  };

  // what generated `web` glue closes over: the heap, string in, string out
  const glue = {
    H: heap,
    S: text,
    // an exception in an import whose Echo side returns a `result`
    F: fail,
    // an exception in any other import: a zero value inside js::attempt, else
    // the end of the instance
    E: swallow,
    R(value, lenPtr) {
      return value === null || value === undefined ? 0 : give(value, lenPtr);
    },
  };

  return {
    heap,
    glue,
    writer: () => {
      if (dead !== null) throw dead;
      return idle.pop() ?? new Writer();
    },
    reader: () => reader.begin(),
    imports: { js, wasi_snapshot_preview1: wasi },
    guard,
    attach(instance) {
      exports = instance.exports;
      memory = exports.memory;
    },
    get exports() {
      return exports;
    },
    get dead() {
      return dead;
    },
    // slots the JS side still holds beyond the fixed ones; the leak check
    live() {
      let n = 0;
      for (let i = RESERVED; i < heap.length; i++) if (heap[i] !== undefined) n++;
      return n;
    },
  };
}

async function compile(source) {
  if (source instanceof WebAssembly.Module) return source;
  if (source instanceof ArrayBuffer || ArrayBuffer.isView(source)) {
    return WebAssembly.compile(source);
  }
  const response = source instanceof Response ? source : await fetch(source);
  if (!response.ok) {
    throw new Error(`could not load ${response.url}: ${response.status}`);
  }
  if (WebAssembly.compileStreaming && response.headers.get('content-type') === 'application/wasm') {
    return WebAssembly.compileStreaming(response);
  }
  return WebAssembly.compile(await response.arrayBuffer());
}

// Load an Echo wasm module and run its start export. `imports` adds modules
// next to "js" and the wasi shim, either as an object or as a function of
// the runtime (how the generated "web" glue gets at the heap). Any import
// still missing becomes a stub that says which one it was. `ready` gets the
// runtime before any Echo code runs, so a host function called from start can
// already call back into the exports.
export async function load(source, { imports = {}, start = 'start', ready } = {}) {
  const runtime = createRuntime();
  const module = await compile(source);
  const extra = typeof imports === 'function' ? imports(runtime) : imports;
  const object = { ...runtime.imports, ...extra };
  for (const entry of WebAssembly.Module.imports(module)) {
    object[entry.module] ??= {};
    if (entry.kind !== 'function' || entry.name in object[entry.module]) continue;
    object[entry.module][entry.name] = entry.module === 'wasi_snapshot_preview1'
      ? () => ENOSYS
      : () => {
        throw new Error(`libweb: import ${entry.module}.${entry.name} has no implementation`);
      };
  }
  const instance = await WebAssembly.instantiate(module, object);
  runtime.attach(instance);
  const exports = instance.exports;
  ready?.(runtime);
  runtime.guard(() => exports._initialize?.());
  // generated: registers the #[web::import] implementations
  runtime.guard(() => exports.__boot_init?.());
  if (start && typeof exports[start] === 'function') {
    runtime.guard(() => exports[start]());
  }
  return runtime;
}
