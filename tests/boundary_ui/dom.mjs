// The DOM the ui layer uses: a real sibling list, fragments that empty into
// their new parent, and comments and SVG elements one can tell apart. Counts
// insertions, so a test can tell a move from a rebuild.
export const counts = { inserted: 0 };

class Node extends EventTarget {
  parentNode = null;
  childNodes = [];
  data = '';
  get nextSibling() {
    const all = this.parentNode?.childNodes;
    return all?.[all.indexOf(this) + 1] ?? null;
  }
  hasChildNodes() { return this.childNodes.length > 0; }
  insertBefore(node, before) {
    if (!(node instanceof Node)) throw new TypeError('not a Node');
    for (let up = this; up; up = up.parentNode) if (up === node) throw new Error('HierarchyRequestError');
    if (before !== null && before.parentNode !== this) throw new Error('NotFoundError');
    counts.inserted++;
    if (before === node) before = node.nextSibling;
    const list = node instanceof DocumentFragment ? [...node.childNodes] : [node];
    for (const n of list) {
      n.parentNode?.removeChild(n);
      const at = before === null ? this.childNodes.length : this.childNodes.indexOf(before);
      this.childNodes.splice(at, 0, n);
      n.parentNode = this;
    }
    return node;
  }
  appendChild(node) { return this.insertBefore(node, null); }
  removeChild(node) {
    if (node.parentNode !== this) throw new Error('NotFoundError');
    this.childNodes.splice(this.childNodes.indexOf(node), 1);
    node.parentNode = null;
    return node;
  }
  remove() { this.parentNode?.removeChild(this); }
  get textContent() {
    return this.data + this.childNodes.filter((n) => !(n instanceof Comment)).map((n) => n.textContent).join('');
  }
  set textContent(v) {
    for (const n of [...this.childNodes]) this.removeChild(n);
    if (v === '') return;
    // not an insertion anybody asked for
    this.appendChild(new Text(v));
    counts.inserted--;
  }
}
class CharacterData extends Node { constructor(data) { super(); this.data = data; } }
class Text extends CharacterData {}
class Comment extends CharacterData {}
class DocumentFragment extends Node {}
class Element extends Node {
  attributes = {};
  constructor(tag) { super(); this.tagName = tag; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  removeAttribute(name) { delete this.attributes[name]; }
}
class HTMLElement extends Element {
  value = '';
  hidden = false;
}
class SVGElement extends Element {}

const app = new HTMLElement('main');
globalThis.document = {
  createElement: (tag) => new HTMLElement(tag),
  createElementNS(space, tag) {
    if (space !== 'http://www.w3.org/2000/svg') throw new Error('NamespaceError');
    return new SVGElement(tag);
  },
  createTextNode: (data) => new Text(data),
  createComment: (data) => new Comment(data),
  createDocumentFragment: () => new DocumentFragment(),
  querySelector: (selector) => (selector === '#app' ? app : null),
};
Object.assign(globalThis, { Node, Element, HTMLElement, SVGElement, Text, Comment, DocumentFragment });

// markup without the comments, so a test reads what a person would see
export const markup = (node = app) => node.childNodes.map((n) => {
  if (n instanceof Comment) return '';
  if (n instanceof Text) return n.data;
  const attributes = Object.entries(n.attributes).map(([k, v]) => ` ${k}=${v}`).join('');
  return `<${n.tagName}${attributes}${n.hidden ? ' hidden' : ''}>${markup(n)}</${n.tagName}>`;
}).join('');
export const find = (tag, node = app) => {
  for (const n of node.childNodes) {
    if (n.tagName === tag) return n;
    const found = find(tag, n);
    if (found) return found;
  }
  return null;
};
export { app };
