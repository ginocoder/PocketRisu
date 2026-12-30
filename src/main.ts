import "./ts/polyfill";
import { initChatActivity } from './ts/sync/chatActivity';
import "core-js/actual"
import "./ts/log-capture"
import "./ts/storage/database.svelte"
import App from "./App.svelte";
import { loadData } from "./ts/bootstrap";
import { initHotkey } from "./ts/hotkey";
import { initScrollbarAutoHide } from "./ts/gui/scrollbarAutoHide";
import { preLoadCheck } from "./preload";
import { mount } from "svelte";

window.addEventListener('vite:preloadError', (event) => {
    console.error("Chunk load error detected:", event);
    alert("The server has been updated or the network connection has been lost. Please refresh the page.");
});

// Register without requesting notification permission. Subscription remains an
// explicit settings action and no private API responses are cached by sw.js.
if (window.isSecureContext && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
}
preLoadCheck()
let app = mount(App, {
    target: document.getElementById("app"),
});
loadData()
initHotkey()
initScrollbarAutoHide()
initChatActivity()
document.getElementById('preloading').remove()

export default app;