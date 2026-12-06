<script setup lang="ts">
import { defineAsyncComponent, nextTick, onMounted, ref } from 'vue';
import './terminal.css';

const shell = ref('');
const error = ref('');
const loading = ref(true);
const authenticated = ref(false);
const page = location.pathname.split('/')[1];
const loginEntry = page === 'account' && new URLSearchParams(location.search).get('panel') === 'login';
const market = page === 'market';
const locationPanel = new URLSearchParams(location.search).get('panel');
const Market = defineAsyncComponent(() => import('./Market.vue'));
const AccountProfile = defineAsyncComponent(() => import('./AccountProfile.vue'));
const Community = defineAsyncComponent(() => import('./Community.vue'));
const TradeReturns = defineAsyncComponent(() => import('./TradeReturns.vue'));

function loadScript(src: string) {
  return new Promise<void>((resolve, reject) => {
    const element = document.createElement('script');
    element.src = new URL(src, location.origin + '/').href;
    element.onload = () => resolve();
    element.onerror = () => reject(new Error('无法加载 ' + src));
    document.head.append(element);
  });
}

onMounted(async () => {
  try {
    const response = await fetch('/terminal-shell.html');
    if (!response.ok) throw new Error('行情终端返回 HTTP ' + response.status);
    const source = new DOMParser().parseFromString(await response.text(), 'text/html');
    const stylesheets = [...source.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"][href]')];
    const scripts = [...source.querySelectorAll('script[src]')].map(script => script.getAttribute('src')!);
    if (!stylesheets.length || !scripts.length || !source.getElementById('chart-container')) {
      throw new Error('行情终端模板不完整');
    }

    await Promise.all(stylesheets.map(stylesheet => new Promise<void>((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = new URL(stylesheet.getAttribute('href')!, location.origin + '/').href;
      link.onload = () => resolve();
      link.onerror = () => reject(new Error('无法加载行情终端样式'));
      document.head.append(link);
    })));

    document.body.classList.add('vue-terminal', 'view-quote');
    source.querySelector('#main-nav [data-view=quote]')?.setAttribute('href', '/terminal/');
    source.querySelector('#main-nav [data-view=analysis]')?.setAttribute('href', '/terminal/?view=analysis');
    source.querySelector('.quote-watch-link')?.setAttribute('href', '/terminal/?view=analysis');
    source.querySelector('#main-nav [data-view=user]')?.setAttribute('href', '/account/');
    if (market) {
      source.querySelector('#main-nav [data-view=quote]')?.classList.remove('active');
      source.querySelector('#main-nav a[href="/market/"]')?.setAttribute('aria-current', 'page');
    }
    for (const script of source.querySelectorAll('script')) script.remove();
    shell.value = source.body.innerHTML;
    await nextTick();
    for (const src of scripts) await loadScript(src);
    const authReady = new Promise<boolean>(resolve => {
      document.addEventListener('panpanle:auth-ready', event => resolve((event as CustomEvent<boolean>).detail), { once: true });
    });
    document.dispatchEvent(new Event('panpanle:terminal-ready'));
    authenticated.value = await authReady;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
    document.body.classList.remove('vue-terminal', 'view-quote');
    shell.value = '';
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <p v-if="loading" class="terminal-status" role="status">正在加载行情终端…</p>
  <p v-if="error" class="terminal-status" role="alert">{{ error }} <a href="/terminal-shell.html">打开经典终端</a></p>
  <!-- The template is supplied by this application's existing static entry. -->
  <div id="terminal-shell" v-show="authenticated || loginEntry" :inert="loading || Boolean(error)" v-html="shell"></div>
  <Market v-if="authenticated && market && !loading && !error" />
  <Teleport v-if="authenticated && !loading && !error && locationPanel === 'profile'" to="#account-profile">
    <AccountProfile />
  </Teleport>
  <Teleport v-if="authenticated && !loading && !error && page === 'community'" to="#community-box">
    <Community />
  </Teleport>
  <Teleport v-if="authenticated && !loading && !error && page === 'returns'" to="#returns-box">
    <TradeReturns />
  </Teleport>
</template>
