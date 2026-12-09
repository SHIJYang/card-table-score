<template>
  <div class="page-disabled">
    <div class="pd-card">
      <div class="pd-icon">
        <el-icon :size="34"><Lock /></el-icon>
      </div>
      <h1>{{ t('pageDisabled.title') }}</h1>
      <p class="pd-name">{{ pageName }}</p>
      <p class="pd-desc">{{ t('pageDisabled.desc') }}</p>
      <div class="pd-actions">
        <el-button type="primary" @click="$emit('enable')">
          {{ t('pageDisabled.enable') }}
        </el-button>
        <el-button @click="$emit('home')">{{ t('pageDisabled.home') }}</el-button>
      </div>
      <p class="pd-tip">{{ t('pageDisabled.tip') }}</p>
    </div>
  </div>
</template>

<script setup>
import { useI18n } from 'vue-i18n'
import { Lock } from '@element-plus/icons-vue'

defineProps({
  pageName: { type: String, default: '' }
})
defineEmits(['enable', 'home'])
const { t } = useI18n()
</script>

<style scoped>
.page-disabled {
  min-height: calc(100vh - 55px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--bgPrimary-color);
}

.pd-card {
  width: min(440px, 100%);
  padding: 40px 32px 30px;
  text-align: center;
  border-radius: 20px;
  background: var(--bgSecondary-color);
  border: 1px solid var(--border-color);
  box-shadow: var(--boxShadow);
}

.pd-icon {
  width: 72px;
  height: 72px;
  margin: 0 auto 18px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--primary-color);
  background: color-mix(in srgb, var(--primary-color), transparent 88%);
}

.pd-card h1 {
  margin: 0 0 8px;
  font-size: 22px;
  color: var(--text-color);
}

.pd-name {
  margin: 0 0 14px;
  font-size: 15px;
  font-weight: 700;
  color: var(--primary-color);
}

.pd-desc {
  margin: 0 0 24px;
  font-size: 14px;
  line-height: 1.7;
  color: var(--textSecondary-color);
}

.pd-actions {
  display: flex;
  gap: 12px;
  justify-content: center;
  flex-wrap: wrap;
}

.pd-tip {
  margin: 22px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--textSecondary-color);
  opacity: 0.75;
}
</style>
