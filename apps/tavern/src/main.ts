import { mount } from "svelte";
import App from "./App.svelte";
import "./app.css";
mount(App, { target: document.getElementById("app")! });

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => console.warn('酒馆离线缓存安装失败'));
}
