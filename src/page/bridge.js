// Runs in the page's own world, where the player's API is. Answers requests from the content script.
export function serve(handlers) {
  document.addEventListener('langsubs:request', async event => {
    const { id, type, params } = JSON.parse(event.detail);
    let answer;
    try {
      answer = { id, result: await handlers[type](params) };
    } catch (error) {
      answer = { id, error: String(error?.message ?? error) };
    }
    document.dispatchEvent(new CustomEvent('langsubs:response', { detail: JSON.stringify(answer) }));
  });
}

export const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
