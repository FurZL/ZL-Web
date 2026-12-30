import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'
import { registerWebServiceWorker } from '@/utils/webSw'
import './assets/main.css'

createApp(App).use(createPinia()).use(router).mount('#app')
registerWebServiceWorker()
