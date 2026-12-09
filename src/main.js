import { createApp } from 'vue'
import { createPinia } from 'pinia'

import 'element-plus/theme-chalk/dark/css-vars.css'

// 引入全局样式
import './index.css'
import ElementPlus from 'element-plus'
import 'element-plus/dist/index.css'

import router, { prefetchRouteModules } from './router'
import App from './App.vue'


import { initTheme } from './theme/index.js'

import i18n from './plugins/i18n'
import { useSettingsStore } from './store'


// 创建应用
const app = createApp(App)

// 使用 Pinia（必须在 Mock 前）
const pinia = createPinia()
app.use(pinia)




// 初始化主题
initTheme()

// 使用其他插件
app.use(router)
app.use(ElementPlus)
app.use(i18n)

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js')
      .then((registration) => {
        console.log('✅ Service Worker registered with scope:', registration.scope)
      })
      .catch((error) => {
        console.warn('⚠️ Service Worker registration failed:', error)
      })
  })
}

// 挂载
app.mount('#app')

// 首屏渲染完成后，空闲时预取其它路由模块，避免首次点击路由时才下载 chunk。
// 传入页面开关判断：关闭的页面（含默认关闭的注销页面）不下载其代码块。
const settingsStore = useSettingsStore()
prefetchRouteModules((path) => settingsStore.isPageEnabled(path))