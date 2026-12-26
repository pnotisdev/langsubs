// Requests to the script in the page's world (src/page/).
const pending = new Map();
let next = 1;
document.addEventListener('langsubs:response', event => {
  const { id, result, error } = JSON.parse(event.detail), request = pending.get(id);
  pending.delete(id);
  if (error) request?.reject(new Error(error)); else request?.resolve(result);
});
export const page = (type, params = {}) => new Promise((resolve, reject) => {
  const id = `${Date.now()}-${next++}`;
  pending.set(id, { resolve, reject });
  document.dispatchEvent(new CustomEvent('langsubs:request', { detail: JSON.stringify({ id, type, params }) }));
});
