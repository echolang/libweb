// The few DOM classes `web` and `ui` touch in these tests, on Node's own
// EventTarget. Counts insertions, so a test can tell a move from a rebuild.
export const counts = { inserted: 0 };

class Node extends EventTarget {
  parentNode = null;
  childNodes = [];
  data = '';
  remove() {
    if (this.parentNode === null) return;
    const all = this.parentNode.childNodes;
    all.splice(all.indexOf(this), 1);
    this.parentNode = null;
  }
  insertBefore(node, before) {
    if (node === this) throw new Error('HierarchyRequestError');
    counts.inserted++;
    node.remove();
    const at = before === null ? this.childNodes.length : this.childNodes.indexOf(before);
    if (at === -1) throw new Error('NotFoundError');
    this.childNodes.splice(at, 0, node);
    node.parentNode = this;
    return node;
  }
  appendChild(node) { return this.insertBefore(node, null); }
  get textContent() { return this.data + this.childNodes.map((n) => n.textContent).join(''); }
  set textContent(v) { this.childNodes = []; this.data = v; }
}
class Element extends Node {
  value = '';
  constructor(tag) { super(); this.tagName = tag; }
}
class HTMLElement extends Element {}

const app = new HTMLElement('main');
globalThis.document = {
  createElement(tag) {
    if (!/^[a-z][a-z0-9-]*$/i.test(tag)) throw new Error(`InvalidCharacterError: ${tag}`);
    return new HTMLElement(tag);
  },
  querySelector: (selector) => (selector === '#app' ? app : null),
};
Object.assign(globalThis, { Node, Element, HTMLElement });
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(performance.now()), 1);
export { app };
