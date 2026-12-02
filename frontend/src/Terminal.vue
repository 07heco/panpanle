<script setup lang="ts">
import { defineAsyncComponent, nextTick, onMounted, ref } from 'vue';
import './terminal.css';

const shell = ref('');
const error = ref('');
const loading = ref(true);
const market = location.pathname.split('/')[1] === 'market';
const Market = defineAsyncComponent(() => import('./Market.vue'));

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
    const response = await fetch('/');
    if (!response.ok) throw new Error('行情终端返回 HTTP ' + response.status);
    const source = new DOMParser().parseFromString(await response.text(), 'text/html');
    const stylesheet = source.querySelector<HTMLLinkElement>('link[rel="stylesheet"]');
    const scripts = [...source.querySelectorAll('script[src]')].map(script => script.getAttribute('src')!);
    if (!stylesheet || !scripts.length || !source.getElementById('chart-container')) {
      throw new Error('行情终端模板不完整');
    }

    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL(stylesheet.getAttribute('href')!, location.origin + '/').href;
    await new Promise<void>((resolve, reject) => {
      link.onload = () => resolve();
      link.onerror = () => reject(new Error('无法加载行情终端样式'));
      document.head.append(link);
    });

    document.body.classList.add('vue-terminal', 'view-quote');
    const pages = { offline: '/data-center/', hist: '/history/', user: '/account/' };
    for (const [view, url] of Object.entries(pages)) {
      const button = source.querySelector('#main-nav button[data-view="' + view + '"]');
      if (!button) continue;
      const anchor = source.createElement('a');
      anchor.textContent = button.textContent;
      anchor.href = url;
      button.replaceWith(anchor);
    }
    if (market) {
      source.querySelector('#main-nav button.active')?.classList.remove('active');
      source.querySelector('#main-nav a[href="/market/"]')?.setAttribute('aria-current', 'page');
    }
    for (const script of source.querySelectorAll('script')) script.remove();
    shell.value = source.body.innerHTML;
    await nextTick();
    for (const src of scripts) await loadScript(src);
    document.dispatchEvent(new Event('panpanle:terminal-ready'));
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
  <p v-if="error" class="terminal-status" role="alert">{{ error }} <a href="/">打开经典终端</a></p>
  <!-- The template is supplied by this application's existing static entry. -->
  <div id="terminal-shell" :inert="loading || Boolean(error)" v-html="shell"></div>
  <Market v-if="market && !loading && !error" />
</template>
