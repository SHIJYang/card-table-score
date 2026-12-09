<template>
  <el-config-provider :locale="epLocale">
    <div id="app">
      <Topnav />
      <div class="page-content">
        <!-- 页面开关：被关闭的页面留在当前 URL，显示说明页而非真实组件 -->
        <PageDisabled
          v-if="disabledPage"
          :page-name="disabledPage.name"
          @enable="enableCurrentPage"
          @home="goHome"
        />
        <!-- 可开关页面：真实组件统一由开关决定加载，关闭时不下载代码块 -->
        <component v-else-if="activePageComponent" :is="activePageComponent" />
        <router-view v-else />
      </div>
    </div>
  </el-config-provider>
</template>

<script setup>
import { computed, watch, onMounted, onUnmounted, defineAsyncComponent } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useSettingsStore } from '@/store'
import { useI18n } from 'vue-i18n'
import { toggleablePages, pageLoaders } from './router/index.js'
import PageDisabled from './components/PageDisabled.vue'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import enUs from 'element-plus/es/locale/lang/en'
import Topnav from './views/topnav/TopNav.vue'
import { applyTheme, themes } from './theme/index.js'
import { getBackgroundMusicManager } from './utils/audio/backgroundMusicManager.js'
const settingsStore = useSettingsStore()
const route = useRoute()
const router = useRouter()
const { locale, t } = useI18n()

// 当前路由被关闭时，构造说明页需要的信息（URL 保持不变）
const disabledPage = computed(() => {
  const meta = toggleablePages.find((p) => p.path === route.path)
  if (!meta || settingsStore.isPageEnabled(route.path)) return null
  return { path: route.path, name: t(`nav.${meta.navKey}`) }
})

// 所有可开关页面的真实组件都由这里按开关加载；缓存异步组件避免反复挂载
const pageComponentCache = new Map()
const activePageComponent = computed(() => {
  const meta = toggleablePages.find((p) => p.path === route.path)
  if (!meta || !settingsStore.isPageEnabled(route.path)) return null
  const loader = pageLoaders[route.path]
  if (!loader) return null
  if (!pageComponentCache.has(route.path)) {
    pageComponentCache.set(route.path, defineAsyncComponent(loader))
  }
  return pageComponentCache.get(route.path)
})

function enableCurrentPage() {
  if (!disabledPage.value) return
  settingsStore.setPageEnabled(disabledPage.value.path, true)
}

function goHome() {
  router.push('/')
}
const bgmManager = getBackgroundMusicManager()

// Element Plus 内置文案跟随应用语言
const EP_LOCALES = { 'zh-CN': zhCn, 'en-US': enUs }
const epLocale = computed(() => EP_LOCALES[settingsStore.language] || zhCn)

// 语言切换
watch(
  () => settingsStore.language,
  (newLang) => {
    locale.value = newLang
    document.documentElement.lang = newLang
  },
  { immediate: true }
)

// 主题切换 - 只保留一个主题监听，并移除Element Plus的暗黑模式切换
watch(
  () => settingsStore.theme,
  (themeName) => {
    // 只应用自定义主题，不再处理Element Plus的暗黑模式
    const theme = themes[themeName] || themes.light
    applyTheme(theme)
  },
  { immediate: true }
)

// 音乐开关监听
watch(
  () => settingsStore.musicEnabled,
  (enabled) => {
    if (enabled) {
      bgmManager.start()
    } else {
      bgmManager.stop()
    }
  },
  { immediate: true }
)

// 音量监听
watch(
  () => settingsStore.volume,
  (volume) => {
    bgmManager.setVolume(volume / 100)
  },
  { immediate: true }
)

// 组件挂载
onMounted(async () => {
  // 背景音乐数据是 base64 音频（约 90KB），动态导入，不阻塞首屏
  const { default: trackData } = await import('./assets/track.json')
  bgmManager.loadTracks(trackData)

  // 数据就绪后再启动音乐（start 在无曲目时会被忽略）
  if (settingsStore.musicEnabled) {
    bgmManager.start()
  }
})

// 组件卸载
onUnmounted(() => {
  bgmManager.stop()
})
</script>

<style>
/* 全局样式保持不变 */
#app {
  min-height: 100vh;
  width: 100%;
  font-family:
    -apple-system,
    BlinkMacSystemFont,
    "Segoe UI",
    "PingFang SC",
    "Hiragino Sans GB",
    "Microsoft YaHei",
    "Helvetica Neue",
    Helvetica,
    Arial,
    sans-serif,
    "Apple Color Emoji",
    "Segoe UI Emoji";
  background: linear-gradient(
    135deg,
    var(--bgPrimary-color) 0%,
    var(--bgSecondary-color) 100%
  );
  display: flex;
  flex-direction: column;
}

.page-content {
  flex: 1;
  overflow: auto;
}

/* 自定义滚动条 */
::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}
::-webkit-scrollbar-track {
  background: var(--bgSecondary-color);
  border-radius: 4px;
}
::-webkit-scrollbar-thumb {
  background: var(--border-color);
  border-radius: 4px;
}
::-webkit-scrollbar-thumb:hover {
  background: var(--textSecondary-color);
}
</style>