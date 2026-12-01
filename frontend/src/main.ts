import { createApp } from 'vue';
import 'element-plus/theme-chalk/dark/css-vars.css';
import './style.css';
import './workspace.css';

const screens = {
  terminal: () => import('./Terminal.vue'),
  account: () => import('./Account.vue'),
  history: () => import('./History.vue'),
  market: () => import('./Market.vue'),
  community: () => import('./Community.vue'),
  returns: () => import('./TradeReturns.vue'),
  offline: () => import('./DataCenter.vue'),
};
const page = (new URLSearchParams(location.search).get('page') || location.pathname.split('/')[1]) as keyof typeof screens;
const load = Object.hasOwn(screens, page) ? screens[page] : screens.offline;
void load().then(({ default: Screen }) => createApp(Screen).mount('#app'));
