// The background page: the engine every tab shares, and the two things only it can open.
import './engine/host.js';

browser.runtime.onMessage.addListener(message => { if (message?.type === 'open-options') browser.runtime.openOptionsPage(); });
browser.browserAction.onClicked.addListener(() => browser.runtime.openOptionsPage());
