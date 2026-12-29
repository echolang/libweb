# libweb

Echo in the browser. A JS object heap whose slots Echo allocates, strings and callbacks across the wasm boundary, and a DOM layer on top.

Built with `--target-os wasi`, the host functions are wasm imports a page fills from `runtime/runtime.js`. On every other OS they are a fake host in Echo, so `echoc test` runs the heap, the callback table and the DOM wrappers natively.

## Start

You need `echoc` 0.19 or newer and a [WASI SDK](https://github.com/WebAssembly/wasi-sdk/releases): unpack a release and point `WASI_SDK_PATH` at it, or put it in `/opt/wasi-sdk`.

The page is a wasm reactor plus a bit of JS. `ecoweb` (in `cli/`) writes the Echo shims, builds the wasm, and emits `dist/<name>.js`, `.d.ts` and `.wasm`. Build it from a checkout, once:

```bash
git clone https://github.com/echolang/libweb
cd libweb/cli
epm install
echoc install
```

Then, anywhere:

```bash
ecoweb new my-app
cd my-app
epm add echolang/libweb
ecoweb dev
```

`dev` serves on port 8000, rebuilds on save, and reloads the page. `ecoweb build` writes `dist/` and stops, without asserts and debug info. `ecoweb` and libweb have to agree on the boundary; a mismatch is refused, and the message says which one to update.

To work against a checkout instead of the package, `ecoweb new my-app --libweb ../libweb` and skip the `epm add`.

## A page

`#[web::start]` runs once the page has loaded the module. Query the DOM, listen, write text. The types are the WebIDL ones, with the `HTML` prefix kept: `web::Element`, `web::MouseEvent`.

```echo
#[web::start]
public function start() : void
{
    web::Element $label = guard web::query('#count') else {
        return;
    };
    web::Element $button = guard web::query('#inc') else {
        return;
    };
    $tally = Tally();

    $button->on(click: function(web::MouseEvent $e) : void {
        $tally->clicks = $tally->clicks + 1;
        $label->text("{$tally->clicks}");
    });
}
```

The page imports the generated module:

```html
<script type="module">
  import init from "./dist/counter.js";
  window.echo = await init();
</script>
```

`web::create('li')` makes a detached element. `$el->append($child)`, `$el->text('...')`, `$el->cls('done', true)` are the short forms. `on(click: ...)`, `on(input: ...)`, `on(keydown: ...)` are labelled overloads of `on`; the unlabelled `on('custom', $fn)` takes any event name.

An element converts to any of its ancestors, so `const web::Element&` takes a `web::HTMLElement` and an `array<web::Node>` holds both. The way down is checked: `web::HTMLInputElement::from($el)`. To keep the exact type, take the `Like`: `function<T : web::ElementLike>(const T& $el)`.

## Listeners

`on` answers a `Subscription`. Ignore it and the listener stays, `stop()` it and the listener is gone. `listen` answers a `Listener` instead, which removes itself when it dies.

One thing to know. A closure that captures the element it listens on keeps both alive for good: Echo holds the element, the element holds the closure, and no garbage collector sees across. So for an element that comes and goes, keep the `Subscription` and `stop()` it, or ask the event for its `currentTarget()` instead of capturing. Inside `ui` this is done for you.

`stop()` frees the closure and what it captured at once. So do a fired `timeout`, a stopped `Timer` or `Frames`, and a promise that settled. For your own callbacks, `js::Callback($fn)` has a `release()`; `js::callback($fn)` waits for the JS garbage collector.

## When the DOM throws

Calls that throw in ordinary use return a `result` or a `status`: `querySelector`, `createElement`, `setAttribute`, `insertBefore`, `localStorage`, `setItem` and so on. Setters and constructors can too: `$el->outerHTML(...)`, `web::ImageData::create(...)`. Ignore the answer and the failure is ignored with it; `js::report(...)` prints it.

```echo
web::Storage $store = guard web::window()->localStorage() else ($e) {
    return;
};
```

The short forms (`web::query`, `append`, `cls`) print the exception on the console and carry on. Any other call has nowhere to put one, so the instance panics with the exception as its `cause`, unless it runs inside `js::attempt`. In there the call answers a zero value and the closure runs on:

```echo
status<js::Error> $done = js::attempt(function() : void {
    $canvas->width(4096);
});
```

## The ui layer

`ui::signal`, `ui::memo` and `ui::effect` are the Solid model: reading subscribes, and a change reruns exactly what read it. A memo is lazy, and one that comes out equal stops the change there. For a type without `==`, `ui::memo($fn, same: ...)` takes the comparison.

What an effect creates while it runs belongs to that run and is gone before the next one: inner effects, listeners, `ui::cleanup` closures.

```echo
ui::mount('#app', function() : ui::View {
    return ui::each<Entry>('ul', $entries, function(Entry $e) : string {
        return "{$e->id}";
    }, function(ui::Signal<Entry> $e) : ui::View {
        return ui::el('li')->text(function() : string { return $e->get()->name; });
    }, same: function(Entry $a, Entry $b) : bool {
        return $a->name == $b->name;
    });
});
```

`ui::each` takes a signal or a memo, so a filtered or sorted list is a `ui::memo` away. A row is built once per key and gets its item as a signal, so a changed item updates the row in place. An item equal to the one its row shows leaves the row alone: by `same:`, or by `==` when you leave `same:` out. A struct has no `==` until you write one. Compare everything the row shows. A class object changed in place always looks unchanged, so keep items as structs here.

Leave out the tag and the rows come without an element around them. `ui::when` builds a view while a condition holds and disposes it afterwards, `ui::fragment` groups views without a wrapper, and `ui::svg` makes SVG elements:

```echo
ui::when(function() : bool { return $user->get()->known; }, function() : ui::View {
    return ui::fragment([ui::el('h1')->text('Hello'), ui::el('p')->text('Good to see you')]);
}, else: function() : ui::View {
    return ui::el('a')->attr('href', '/login')->text('Log in');
});
```

`ui::el` answers a `ui::Element`, the type that chains. `ui::View` is anything that can go on the page, and an `Element` turns into one by itself. `get()` copies the value; `$entries->read()->count()` borrows it for the statement.

`mount` answers the `Root`, or null when nothing matches; `dispose()` takes everything off the page again.

`js::global('console')->call('log', 'ready')` is the dynamic surface, the `js-sys` of it. Reach for `web` first.

`js::view($data, $fn)` lends an array to JS without a copy, for the length of `$fn`. `js::copy($data)` makes a typed array JS may keep.

## Exports

`#[web::export]` on a function, struct, enum or class is callable from JS, typed in the generated `.d.ts`. Defaults, `result`, `T?`, labelled constructors all survive the boundary. A failed `result` is thrown as an `EchoError`, so it can only be the whole return. A wrong argument (an unknown enum case, another class, a hole before a given optional one) is a `TypeError` and never reaches Echo. The same Echo object is the same JS object for as long as JS holds it, so `free()` ends it for everyone who does.

```echo
#[web::export]
public function greet(string $name, string $greeting = 'Hello') : string
{
    return "{$greeting}, {$name}!";
}

#[web::export]
public struct Vec2
{
    public float64 $x;
    public float64 $y;
}
```

```js
import init, { greet, Vec2 } from "./dist/geo.js";
await init();
greet("browser");           // "Hello, browser!"
new Vec2({ x: 1, y: 2 });
```

`#[web::import: "./host.js"]` is the other direction: an interface whose methods a JS module implements, and Echo calls through `web::imported<Host>()`. A method that returns `result<T, js::Error>` or `status<js::Error>` gets what the JS function throws; any other method panics, unless a `js::attempt` is open.

## Fetch

`web::fetch` finishes in Echo. A closure gets a `result` with the body. A failed request is an enum case.

```echo
web::fetch($url)->text(function(result<string, web::FetchError> $r) : void {
    string $body = guard $r else ($e) {
        return;
    };
    $el->text($body);
});
```

`text`, `json` (a `js::Value`) and `bytes` are the three readers.

## Tests and examples

```bash
echoc test
```

The fake host records every DOM call in `js::FakeHost::$log`, and `web::FakeWeb` sets what a call answers. That is enough for the heap, the callbacks, the wrappers and `ui`. The JS half needs the real thing: `tests/boundary` and `tests/boundary_ui` are built to wasm and run by Node.

```bash
cd tests/boundary
ecoweb build
node --expose-gc run.mjs
```

The examples live under `examples/`. `counter` is the snippet above. `todo` keeps items in Echo and redraws. `reactive` is the same list as `ui::Signal` plus `ui::el`. `cube` is WebGL2. `exports` is the `.d.ts` surface, including `#[web::import]`.

```bash
cd examples/counter
ecoweb dev
```

`docs/abi.md` is the boundary: heap slots, the `js` / `web` / `app` imports, the wire. Change one side, change that file.

## Generating

The committed `src/web/api/*.eco`, the host stubs and `runtime/web-glue.js` come from the WebIDL in `idl/`, pinned to [w3c/webref](https://github.com/w3c/webref) commit `779c672d55364be99030ecee4c0a96c297f043fa`. The generator is its own module, so a broken generated file cannot stop the tool that regenerates it:

```bash
cd gen
echoc run --target generate
echoc run --target generate -- --check
```

`--check` regenerates in memory, byte-compares, writes nothing, and exits 1 on drift. Each member is written once, as a default body on its interface's `Like`. Which calls return a `result` is the list in `gen/src/select.eco`, WebIDL does not say: `Owner.member` for an operation or getter, `Owner.member=` for a setter, `Owner.new` for a constructor. To bump the IDL: fetch the same file names at a newer commit, change the SHA in `idl/SOURCE.md`, regenerate, review the diff.

MIT. Copyright (c) 2026 Mario Döring.
