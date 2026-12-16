import { DOMParser, XMLSerializer } from "@xmldom/xmldom";

export type El = any; // xmldom's DOM types are looser than lib.dom, so the tree is typed loosely
export const NS = {
  w: "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  r: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  a: "http://schemas.openxmlformats.org/drawingml/2006/main",
  mc: "http://schemas.openxmlformats.org/markup-compatibility/2006",
  v: "urn:schemas-microsoft-com:vml",
  o: "urn:schemas-microsoft-com:office:office",
  rel: "http://schemas.openxmlformats.org/package/2006/relationships",
  ct: "http://schemas.openxmlformats.org/package/2006/content-types",
};

/** Parse XML. Entities are not resolved and nothing is fetched (xmldom never touches the network). */
export function parseXml(text: string): El {
  const errors: string[] = [];
  const doc = new DOMParser({ onError: (_l: string, m: string) => errors.push(m) } as any).parseFromString(text.replace(/^﻿/, ""), "text/xml");
  if (!doc?.documentElement) throw new Error("not XML");
  return doc;
}

export function serialize(doc: El): string {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + new XMLSerializer().serializeToString(doc.documentElement);
}

export const isEl = (n: El): boolean => n && n.nodeType === 1;
export const is = (n: El, ns: string, local: string): boolean => isEl(n) && n.namespaceURI === ns && n.localName === local;
export const isW = (n: El, local: string): boolean => is(n, NS.w, local);

/** All descendant elements in document order. */
export function* descendants(root: El): Generator<El> {
  const stack: El[] = [];
  const push = (n: El) => { for (let c = n.lastChild; c; c = c.previousSibling) stack.push(c); };
  push(root);
  while (stack.length) {
    const n = stack.pop()!;
    if (isEl(n)) { yield n; push(n); }
  }
}

export function* iterW(root: El, ...locals: string[]): Generator<El> {
  const set = new Set(locals);
  for (const e of descendants(root)) if (e.namespaceURI === NS.w && set.has(e.localName)) yield e;
}

export const children = (n: El): El[] => { const out: El[] = []; for (let c = n.firstChild; c; c = c.nextSibling) if (isEl(c)) out.push(c); return out; };

export function drop(el: El): void { el.parentNode?.removeChild(el); }

/** Replace an element by its children: keep the text, drop the wrapper. */
export function unwrap(el: El): void {
  const parent = el.parentNode;
  if (!parent) return;
  while (el.firstChild) parent.insertBefore(el.firstChild, el);
  parent.removeChild(el);
}

export function textOf(el: El): string {
  let s = "";
  for (let c = el.firstChild; c; c = c.nextSibling) s += c.nodeType === 3 || c.nodeType === 4 ? c.data : isEl(c) ? textOf(c) : "";
  return s;
}
