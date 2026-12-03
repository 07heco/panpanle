import { createApp } from 'vue';
import Terminal from './Terminal.vue';

document.documentElement.classList.remove('dark');
document.title = '盘盘乐';
createApp(Terminal).mount('#app');
