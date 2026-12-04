// In the side panel (panel.js marks it): when the context menu opens another page there, start again from panel.html.
// Loaded by the viewer and the setup page; does nothing in a tab.

const windowId = typeof chrome !== 'undefined' && chrome.runtime?.onMessage ? sessionStorage.getItem('mfv.panel') : null;
if (windowId) {
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'panel-target' && String(msg.windowId) === windowId) location.replace(chrome.runtime.getURL('panel.html'));
  });
}
