import { createApp } from 'vue';

const screens = {
  terminal: () => import('./Terminal.vue'),
  account: () => import('./Terminal.vue'),
  history: () => import('./Terminal.vue'),
  market: () => import('./Terminal.vue'),
  community: () => import('./Community.vue'),
  returns: () => import('./TradeReturns.vue'),
  'data-center': () => import('./Terminal.vue'),
};
const page = (new URLSearchParams(location.search).get('page') || location.pathname.split('/')[1]) as keyof typeof screens;
const load = Object.hasOwn(screens, page) ? screens[page] : screens['data-center'];
const classicLayout = ['terminal', 'market', 'history', 'data-center', 'account'].includes(page);
if (classicLayout) {
  document.documentElement.classList.remove('dark');
  document.querySelector('meta[name="viewport"]')?.setAttribute('content', 'width=980');
  document.title = '盘盘乐';
}

const styles = classicLayout ? [] : [
  import('element-plus/theme-chalk/dark/css-vars.css'),
  import('./style.css'),
  import('./workspace.css'),
];
void Promise.all([load(), ...styles]).then(([{ default: Screen }]) => createApp(Screen).mount('#app'));
