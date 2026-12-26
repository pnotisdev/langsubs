// Talks to the engine in the background page, connecting on the first request.
export class Engine {
  constructor(hello, onWords) {
    this.hello = hello;        // () => the first message of each connection
    this.onWords = onWords;
    this.pending = new Map();
    this.next = 1;
    this.port = null;
  }

  connect() {
    return this.port ??= (async () => {
      const port = browser.runtime.connect({ name: 'engine' });
      port.onMessage.addListener(message => {
        if (message.type === 'words') return this.onWords?.(message);
        const { resolve, reject } = this.pending.get(message.id) ?? {};
        this.pending.delete(message.id);
        if (message.error) reject?.(new Error(message.error)); else resolve?.(message.result);
      });
      port.onDisconnect.addListener(() => this.lost());
      const hello = this.hello?.();
      if (hello) this.send(port, 'hello', hello).then(words => this.onWords?.(words), () => {});
      return port;
    })().catch(error => { this.port = null; throw error; });
  }

  send(port, type, params) {
    return new Promise((resolve, reject) => {
      const id = this.next++;
      this.pending.set(id, { resolve, reject });
      port.postMessage({ ...params, id, type });
    });
  }

  async request(type, params = {}) { return this.send(await this.connect(), type, params); }

  lost() {
    this.port = null;
    for (const { reject } of this.pending.values()) reject(new Error('The langsubs engine stopped'));
    this.pending.clear();
  }

  /** Lets the engine free its memory when no other tab uses it. */
  async release() {
    const port = this.port;
    if (!port) return;
    this.lost();
    (await port.catch(() => null))?.disconnect();
  }
}
