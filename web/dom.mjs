// A small keyed patcher. Interactive nodes keep their identity and listeners are replaced.
export function el(tag, text, cls, key) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (key != null) n.dataset.key = String(key);
  if (text != null) n.textContent = String(text);
  return n;
}
export function join(n, ...children) {
  for (const c of children.flat(Infinity)) if (c != null) n.append(c);
  return n;
}
export function button(key, label, click, selected = false, cls = "") {
  const b = el("button", label, cls, key);
  b.type = "button"; b.onclick = click;
  if (selected) b.setAttribute("aria-current", "page");
  return b;
}
const identity = n => n.nodeType === 1 ? n.dataset.key : undefined;
function similar(a,b) { return a && a.nodeType === b.nodeType && a.nodeName === b.nodeName && identity(a) === identity(b); }
function patch(a,b) {
  if (a.nodeType !== 1) { if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue; return; }
  for (const attr of a.getAttributeNames()) if (attr !== "open" && !b.hasAttribute(attr)) a.removeAttribute(attr);
  for (const attr of b.getAttributeNames()) {
    if (a.getAttribute(attr) !== b.getAttribute(attr)) a.setAttribute(attr,b.getAttribute(attr));
  }
  a.onclick = b.onclick;
  if (b.hasAttribute("data-island")) return;
  children(a, Array.from(b.childNodes));
}
export function children(a, wanted) {
  const keyed = new Map();
  for (const n of a.childNodes) if (identity(n) !== undefined) keyed.set(identity(n), n);
  let cursor = a.firstChild;
  for (const b of wanted.filter(Boolean)) {
    let n = identity(b) !== undefined ? keyed.get(identity(b)) : cursor;
    if (!similar(n,b)) n = null;
    if (n) {
      if (n !== cursor) a.insertBefore(n,cursor);
      patch(n,b); cursor = n.nextSibling;
    } else a.insertBefore(b,cursor);
  }
  while (cursor) { const next = cursor.nextSibling; cursor.remove(); cursor = next; }
}
