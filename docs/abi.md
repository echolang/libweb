# The libweb boundary

Everything that crosses between Echo and JS, in one place. `src/host/wasm.eco`,
`src/js/*.eco` and `runtime/runtime.js` implement it; `cli/src/*.eco` generates
code against it. Change one side, change this file.

`export const ABI` in `runtime/runtime.js` numbers this contract. Bump it with any
change to what generated code relies on, so an ecoweb built for another number
can refuse instead of writing glue that does not fit.

## Heap slots

JS values live in `heap`, a JS array indexed by slot id. **Echo owns the ids
and the counts** (`js::Heap`): `js::Value` is a struct with a copy constructor
that bumps the count and a destructor that drops it. At zero Echo calls
`js.js_drop(id)` and reuses the id.

Because Echo picks the id before JS has a value for it, every import that
makes a value takes an `out` slot instead of returning one. That is what lets
calls be queued later without changing any signature.

| id | value |
|---|---|
| 0 | `undefined` |
| 1 | `null` |
| 2 | `true` |
| 3 | `false` |
| 4 | `globalThis` |
| 5 | `document` |
| 6, 7 | spare |

Fixed slots are never counted and never dropped.

## Imports, module `"js"`

All scalars. `ptr`/`len` are UTF-8 bytes in linear memory.

**No exception crosses.** Unwinding through Echo frames would skip destructors
and leave the stack pointer moved, so every import that can throw catches. There
are three ways out:

- `js_call`, `js_apply`, `js_construct` answer `0` or `1` and leave the result
  or the exception in `out`.
- A fallible import (`js_set`, `js_set_index`, the `web` and `app` ones whose
  Echo side returns a `result`) keeps the exception and raises a flag
  with `__js_fail()`. Echo looks at the flag right after the call and takes the
  exception with `js_thrown(out)`, so a call that works crosses once.
- Any other gives it to the innermost open `js_attempt` and answers zero.
  Without one the instance panics, with the exception as `cause`: there is
  nothing true to go on with.

| import | does |
|---|---|
| `js_drop(id)` | `heap[id] = undefined` |
| `js_string(out, ptr, len)` | decode a string |
| `js_number(out, f64)` / `js_object(out)` / `js_array(out)` | make a value |
| `js_get(out, target, ptr, len)` / `js_get_index(out, target, i)` | read a property; `undefined` in `out` when an open `js_attempt` took the exception |
| `js_set(target, ptr, len, value)` / `js_set_index(target, i, value)` | write one; fallible |
| `js_call(out, target, ptr, len, args, argc) : i32` | `target[name](...args)`; `args` points at `argc` u32 slot ids |
| `js_apply(out, fn, self, args, argc) : i32` | `Reflect.apply` |
| `js_construct(out, ctor, args, argc) : i32` | `Reflect.construct` |
| `js_kind(id) : i32` | `js::Kind` |
| `js_to_number(id) : f64` / `js_truthy(id) : i32` | read a scalar |
| `js_to_string(id, lenPtr) : ptr` | `String(v)`, or `[object Object]` when that throws, written into memory from `__js_alloc`; Echo frees it |
| `js_equals(a, b)` / `js_instanceof(v, ctor)` | `===` / `instanceof` |
| `js_callback(out, slot, generation)` | a JS function that calls `__js_call(slot, generation, frame, argc)` |
| `js_arg(out, frame, i) : i32` | argument `i` of call `frame`; `0` when that call is over |
| `js_return(frame, id)` | the result of call `frame` |
| `js_view(out, kind, ptr, count)` | a typed array over linear memory, no copy (`js::view`). Echo empties the slot with `js_drop` when the closure it lent it to returns |
| `js_copy(out, kind, ptr, count)` | a typed array with a copy (`js::copy`) |
| `js_byte_length(id) : i32` / `js_copy_bytes(id, ptr, len)` | copy an `ArrayBuffer` or typed array into Echo (`Value::bytes`) |
| `js_thrown(out)` | take what the fallible import just before threw |
| `js_attempt()` / `js_attempted(out) : i32` | open `js::attempt` / close it, `1` and the first exception in `out` if one was swallowed |
| `js_report(id)` | `console.error(v)` |
| `js_message(id, lenPtr) : ptr` | `v.message` when that is a string, else as `js_to_string`; never throws |
| `js_unhandled(id)` | treat `v` as an exception no result can carry |

## Imports, modules `"web"` and `"app"`

`"web"` is generated from WebIDL (`gen/`): one import per member variant,
named after the interface that declared it, e.g. `web_Node_appendChild_1`.
Each glue entry catches: `F` keeps the exception for
`js_thrown`, `E` hands it to `js::attempt` or ends the instance. `"app"` is
generated per module for
`#[web::import]` interfaces: `app_<Interface>_<method>`, calling the imported
JS module's export of that name, with the same `F` and `E`.

## Exports libweb adds to every app

| export | does |
|---|---|
| `__js_alloc(size) : ptr` / `__js_free(ptr)` | bytes JS writes into |
| `__js_call(slot, generation, frame, argc)` | run callback `slot`; arguments come lazily through `js_arg`. Does nothing when the generation is an old one |
| `__js_drop_callback(slot, generation)` | the JS function was collected; release the closure unless that happened before |
| `__js_wire(size) : ptr` | the wire buffer, at least `size` bytes |
| `__js_slot() : u32` | a counted slot for a value JS sends in through the wire |
| `__js_fail()` | the fallible import in flight threw |
| `__js_live()` / `__js_live_callbacks()` | leak checks |

## Callbacks

A closure sits in a table slot with a generation, which counts up each time the
slot is given back. The JS function carries both numbers, so one that outlives
its closure can neither run nor free whoever has the slot next.

Echo releases a closure as soon as it knows JS is done: `Subscription::stop`, a
`Listener` that dies, a timeout as it fires, `Timer::stop`, `Frames::stop`, and
both branches of a promise when it settles. Anything else, like a listener whose
element was collected, waits for the `FinalizationRegistry`. Wasm memory is
invisible to the JS collector, so that can take long; `js::Callback` has a
`release()` for code that knows better.

`frame` numbers one call into a closure. Arguments are looked up by it, so they
are the right ones with other calls running inside, and reading them after the
call returned dies with a message.

## The wire

One reusable buffer for everything that is not a scalar. Little endian.

| type | encoding |
|---|---|
| `int8..uint64`, `float32/64` | their bytes |
| `bool` | one byte |
| `usize` | `u32` |
| `string` | `u32` byte count, then UTF-8 |
| `array<T>` | `u32` count, then each `T` |
| `T?` | `u8` 0 or 1, then `T` |
| `result<T, E>`, only as a whole return | `u8` 0 then `T`, or 1 then `E` |
| `status<E>` | `u8` 0, or 1 then `E` |
| enum | `u32` case index, then the payload fields |
| exported struct | each field in order |
| exported class | `u32` handle in the class's table |
| `js::Value` | `u32` slot. In: JS took it from `__js_slot`. Out: Echo pins the value until the next call |

A generated export whose parameters and return are all scalars (numbers,
`bool`, class handles) skips the wire. Otherwise it takes `(…, size)`, reads
its arguments, and returns the byte count of the result it wrote. Trailing
parameters with a default add a `present` count. Arguments are checked and
converted before the call, outside of `guard`. That can run the caller's code, a
getter or a `toString`, and through it another export. So each call encodes into
a buffer of its own, and only `finish` takes slots and touches the wire, with no
foreign code between it and the call. Wasm hands every integer to JS as
signed, so the glue widens unsigned ones on the way out.

## Generated names

| Echo | export |
|---|---|
| `#[web::export] function f` | `__web_f` (or the `#[web::js_name]`) |
| class `C` constructor `i` | `__web_C_new<i>` |
| method or static `m` of `C` | `__web_C_m` |
| class `C` handle release | `__web_C_free` |
| `#[web::start] function` | `__boot_start`, called by `init()` after `_initialize` |
| any `#[web::import]` interface | `__boot_init`, called before start; registers each implementation for `web::imported<T>()` |

## Panics

`die`, a failed assert or a runtime check writes to fd 2 and calls
`proc_exit`. The runtime's WASI shim turns that into `EchoPanic` with the
stderr lines of the call as its message, and the instance is dead: every later
call throws the same panic. A trap or a stack overflow is the same thing, with
the original error as `cause`: imports let no exception through, so whatever
leaves an export has torn down Echo frames. So is a JS exception that neither a
result nor `js::attempt` took.

A callback can die while a DOM call is dispatching it, and the browser reports
that instead of throwing. The next import the frames underneath make throws the
panic again, so they stop too.
