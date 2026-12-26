/** el('div.row.active', {title: 'x', onclick}, ...children). DOM calls only: YouTube blocks HTML strings. */
export function el(selector, props = {}, ...children) {
  const [tag, ...classes] = selector.split('.'), node = document.createElement(tag || 'div');
  if (classes.length) node.className = classes.join(' ');
  for (const [name, value] of Object.entries(props)) {
    if (name === 'data') Object.assign(node.dataset, value);
    else if (name in node) node[name] = value;
    else node.setAttribute(name, value);
  }
  node.append(...children.filter(child => child !== null && child !== undefined && child !== false));
  return node;
}

/** An element of our own in the page, whose content the page's styles can't reach. */
export function shadowHost(name, css, className) {
  const host = document.createElement(name), root = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = css;
  const body = el(`div.${className}`);
  root.append(style, body);
  // The player reacts to clicks and keys anywhere inside it.
  for (const type of ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'wheel', 'contextmenu', 'keydown', 'keyup', 'keypress']) {
    host.addEventListener(type, event => event.stopPropagation(), { passive: true });
  }
  return { host, body };
}

const ICONS = {
  previous: 'M15 5l-7 7 7 7', next: 'M9 5l7 7-7 7', repeat: 'M20 12a8 8 0 1 1-2.6-5.9M20 3v5h-5',
  close: 'M6 6l12 12M18 6L6 18', list: 'M4 6h16M4 12h16M4 18h10', refresh: 'M4 12a8 8 0 0 1 13.7-5.7L20 8M20 3v5h-5M20 12a8 8 0 0 1-13.7 5.7L4 16M4 21v-5h5',
};
export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}
