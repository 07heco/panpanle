import { createApp } from 'vue';
import Terminal from './Terminal.vue';

document.documentElement.classList.remove('dark');
document.querySelector('meta[name="viewport"]')?.setAttribute('content', 'width=980');
document.title = '盘盘乐';
createApp(Terminal).mount('#app');
