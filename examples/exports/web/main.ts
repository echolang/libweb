// Type-checks the generated geo.d.ts the way a TS app would use it.
import init, { add, parse, centroid, area, greet, Counter, EchoError, type Vec2, type Shape, type ParseError } from '../dist/geo.js';

await init();

const sum: number = add(1, 2);
const p: Vec2 | null = centroid([{ x: 1, y: 2 }]);
const s: Shape = { tag: 'rect', size: { x: 1, y: 1 }, label: 'r' };
const a: number = area(s);
const g: string = greet('a') + greet('a', 'b');
try {
  parse('x');
} catch (e) {
  if (e instanceof EchoError) {
    const err = e.value as ParseError;
    if (err.tag === 'badDigit') console.log(err.at);
  }
}
{
  using c = new Counter(1);
  c.inc();
  c.inc(2);
  const v: number = c.value() + Counter.twice(2).value() + Counter.zero().value();
  console.log(v, sum, p, a, g);
}

// @ts-expect-error a string is not a number
add('1', 2);
// @ts-expect-error unknown case
area({ tag: 'triangle' });
