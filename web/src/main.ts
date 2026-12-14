import { createApp } from 'vue';
import App from './App.vue';
import { router } from './router';
import { connectLive } from './live';
import './styles.css';

connectLive();
createApp(App).use(router).mount('#app');
