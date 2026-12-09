<template>
  <div class="settings-page">
    <h1 class="page-title">{{ $t('settings.title') }}</h1>

    <!-- 通用 -->
    <section class="group">
      <h2 class="group-title">{{ $t('settings.groupGeneral') }}</h2>
      <div class="row">
        <span class="row-label">{{ $t('settings.language') }}</span>
        <el-select v-model="settingsStore.language" @change="settingsStore.setLanguage" class="row-control row-select">
          <el-option v-for="langKey in ['zh-CN', 'en-US']" :key="langKey" :label="$t(`settings.languages.${langKey}`)" :value="langKey" />
        </el-select>
      </div>
      <div class="row">
        <span class="row-label">{{ $t('settings.theme') }}</span>
        <div class="theme-seg">
          <button :class="{ on: settingsStore.theme !== 'dark' }" @click="settingsStore.setTheme('light')">☀️ {{ $t('settings.themes.light') }}</button>
          <button :class="{ on: settingsStore.theme === 'dark' }" @click="settingsStore.setTheme('dark')">🌙 {{ $t('settings.themes.dark') }}</button>
        </div>
      </div>
      <div class="row">
        <span class="row-label">{{ $t('settings.autoSave') }}</span>
        <el-switch v-model="settingsStore.autoSave" @change="settingsStore.setAutoSave" />
      </div>
    </section>

    <!-- 声音 -->
    <section class="group">
      <h2 class="group-title">{{ $t('settings.groupSound') }}</h2>
      <div class="row">
        <span class="row-label">{{ $t('settings.sound') }}</span>
        <el-switch v-model="settingsStore.soundEnabled" @change="settingsStore.setSoundEnabled" />
      </div>
      <div class="row">
        <span class="row-label">{{ $t('settings.music') }}</span>
        <el-switch v-model="settingsStore.musicEnabled" @change="settingsStore.setMusicEnabled" />
      </div>
      <div class="row">
        <span class="row-label">{{ $t('settings.volume') }}</span>
        <el-slider v-model="settingsStore.volume" :min="0" :max="100" @change="settingsStore.setVolume" class="row-slider" />
      </div>
      <div class="row">
        <span class="row-label">{{ $t('settings.soundPack') }}</span>
        <el-select v-model="settingsStore.soundPack" @change="settingsStore.setSoundPack" class="row-control row-select">
          <el-option v-for="(name, key) in settingsStore.soundPackOptions" :key="key" :label="name" :value="key" />
        </el-select>
      </div>
      <div class="row" v-if="settingsStore.soundPack === 'custom'">
        <span class="row-label">{{ $t('settings.soundPackUrl') }}</span>
        <el-input v-model="settingsStore.customSoundPackUrl" @change="settingsStore.setCustomSoundPackUrl" :placeholder="$t('settings.soundPackUrlPlaceholder')" class="row-control row-input" />
      </div>
    </section>

    <!-- 高级 -->
    <section class="group">
      <h2 class="group-title">{{ $t('settings.groupAdvanced') }}</h2>
      <div class="row">
        <span class="row-label">{{ $t('settings.tpapi') }}</span>
        <el-input v-model="settingsStore.imgapi" @change="settingsStore.setImgapi" :placeholder="$t('settings.enterApiUrl')" class="row-control row-input" />
      </div>
    </section>

    <!-- 页面管理 -->
    <section class="group">
      <h2 class="group-title">{{ $t('pageManage.title') }}</h2>
      <div class="page-group-title">{{ $t('pageManage.active') }}</div>
      <div class="page-grid">
        <div v-for="p in enabledPages" :key="p.path" class="page-card" :class="{ off: !settingsStore.isPageEnabled(p.path) }">
          <span class="page-emoji">{{ pageIcon(p.navKey) }}</span>
          <span class="page-name">{{ $t(`nav.${p.navKey}`) }}</span>
          <el-switch :model-value="settingsStore.isPageEnabled(p.path)" @update:model-value="settingsStore.setPageEnabled(p.path, $event)" />
        </div>
      </div>

      <template v-if="legacyPages.length">
        <div class="page-group-title">{{ $t('pageManage.retired') }}</div>
        <div class="page-grid">
          <div v-for="p in legacyPages" :key="p.path" class="page-card" :class="{ off: !settingsStore.isPageEnabled(p.path) }">
            <span class="page-emoji">{{ pageIcon(p.navKey) }}</span>
            <span class="page-name">{{ $t(`nav.${p.navKey}`) }}</span>
            <el-switch :model-value="settingsStore.isPageEnabled(p.path)" @update:model-value="settingsStore.setPageEnabled(p.path, $event)" />
          </div>
        </div>
      </template>

      <div class="group-actions">
        <el-button plain size="small" @click="settingsStore.resetPageEnabled">{{ $t('pageManage.reset') }}</el-button>
      </div>
    </section>

    
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { useSettingsStore } from '@/store'
import { toggleablePages } from '@/router/index.js'

const settingsStore = useSettingsStore()

const enabledPages = computed(() => toggleablePages.filter((p) => p.defaultEnabled))
const legacyPages = computed(() => toggleablePages.filter((p) => !p.defaultEnabled))

const PAGE_ICONS = {
  score: '🎯', gomoku: '⚫', '2048': '🔢', yang: '🐑', trees: '🎄', music: '🎵',
  live: '🌱', coaster: '🎢', linerider: '🛹', 'pixel-stack': '🧱', harbor: '🪼',
  dog: '🐶', snake: '🐍', go: '😀', shop: '🛒', try: '🧪', people: '🧍',
  player: '🎮', spindou: '🫘', garden: '🌷', vrview: '🥽',
}
const pageIcon = (key) => PAGE_ICONS[key] || '🎮'
</script>

<style scoped>
.settings-page {
  padding: 18px 24px 48px;
  max-width: 880px;
  margin: 0 auto;
  background: var(--bgPrimary-color);
  min-height: 100vh;
  box-sizing: border-box;
  transition: background 0.3s ease;
}

.page-title {
  margin: 0 0 14px;
  font-size: 20px;
  font-weight: 800;
  color: var(--text-color);
}

.group {
  padding: 12px 0;
  border-top: 1px solid var(--borderLighter-color, var(--border-color));
}
.group:first-of-type {
  border-top: 0;
}
.group-title {
  margin: 0 0 8px;
  font-size: 13px;
  font-weight: 800;
  color: var(--textLight-color, var(--textSecondary-color));
}

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 40px;
  padding: 3px 0;
}
.row-label {
  font-size: 14px;
  color: var(--text-color);
}
.row-control.row-select {
  width: 170px;
  flex: 0 0 auto;
}
.row-control.row-input {
  width: 280px;
  flex: 0 1 280px;
}
.row-slider {
  width: 210px;
  padding: 0;
  box-sizing: border-box;
}

/* 主题分段 */
.theme-seg {
  display: flex;
  gap: 6px;
}
.theme-seg button {
  padding: 6px 14px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bgSecondary-color);
  color: var(--textSecondary-color);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.18s ease;
}
.theme-seg button.on {
  border-color: var(--primary-color);
  color: var(--primary-color);
  background: var(--el-color-primary-light-9, #f5f9ff);
}

/* 页面管理 */
.page-group-title {
  margin: 12px 0 8px;
  font-size: 12px;
  font-weight: 700;
  color: var(--textLight-color, var(--textSecondary-color));
}
.page-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
  gap: 6px;
}
.page-card {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 8px;
  border-radius: 6px;
  transition: background 0.18s ease;
}
.page-card:hover {
  background: var(--bgDisabled-color);
}
.page-card.off {
  opacity: 0.5;
}
.page-emoji {
  flex: 0 0 auto;
  font-size: 15px;
  width: 20px;
  text-align: center;
}
.page-name {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: var(--text-color);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.group-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: 10px;
}

/* Element Plus 覆盖 */
:deep(.el-input__wrapper),
:deep(.el-textarea__inner) {
  background-color: var(--bgDisabled-color) !important;
  box-shadow: 0 0 0 1px var(--border-color) inset !important;
  border-radius: 6px;
}
:deep(.el-input__wrapper:hover),
:deep(.el-input__wrapper.is-focus) {
  box-shadow: 0 0 0 1px var(--primary-color) inset !important;
}
:deep(.el-input__inner) {
  color: var(--text-color);
}
:deep(.el-switch__core) {
  border-color: var(--border-color);
}
:deep(.el-slider__runway) {
  background-color: var(--bgDisabled-color);
}
:deep(.el-slider__bar) {
  background-color: var(--primary-color, #409eff);
}
:deep(.el-button) {
  border-radius: 6px;
}

@media (max-width: 560px) {
  .settings-page {
    padding: 14px 12px 40px;
  }
  .row-control.row-select,
  .row-control.row-input {
    width: 60%;
    flex: 0 1 60%;
  }
  .row-slider {
    width: 50%;
  }
}
</style>
