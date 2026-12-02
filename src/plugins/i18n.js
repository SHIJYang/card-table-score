// src/plugins/i18n.js
import { createI18n } from 'vue-i18n'
import zhCN from '@/locales/zh-CN.json'
import enUS from '@/locales/en-US.json'

// 说明：vue-i18n v11 在 composition 模式（legacy: false）下不再读取
// globalThis.Vue.currentInstance。旧代码从 @vue/runtime-core 里取这个内部变量，
// 但该模块从未导出过它，打包器会报 IMPORT_IS_UNDEFINED，故删除。

// 语言包
const messages = {
  'zh-CN': zhCN,
  'en-US': enUS
  // 可继续添加其他语言，如 'ja-JP': jaJP
}

// 从 localStorage 或默认值获取初始语言
const savedLocale = localStorage.getItem('language') || 'zh-CN'

// 创建 i18n 实例
const i18n = createI18n({
  legacy: false, // 使用 Composition API 模式
  globalInjection: true, // 允许在模板中直接使用 $t()
  locale: savedLocale,
  fallbackLocale: 'en-US',
  messages
})

export default i18n