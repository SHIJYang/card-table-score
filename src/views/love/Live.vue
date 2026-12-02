<template>
  <div class="photo-wall-wrapper">
    <el-empty v-if="items.length === 0 && !imageStore.loading.images" description="暂无照片数据" />

    <div v-if="items.length === 0 && imageStore.loading.images" class="loading-placeholder">
      <el-skeleton :rows="3" animated />
    </div>

    <template v-else>
      <Masonry
        :items="items"
        :column-width="columnWidth"
        :gap="gap"
        :radius="10"
        animate-from="bottom"
        :stagger="0.045"
        :duration="0.62"
        :bounce="0.16"
        hover-effect="zoom"
        captions="hover"
        :lightbox="true"
        :draggable="true"
        @reorder="onReorder"
      />

      <!-- 无限滚动哨兵：放到瀑布流下方，靠近视口就加载下一页 -->
      <div v-show="hasMore" ref="sentinelRef" class="scroll-sentinel">
        <el-icon class="is-loading"><Loading /></el-icon>
      </div>
    </template>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, nextTick, watch } from 'vue'
import { Loading } from '@element-plus/icons-vue'
import { useImageStore } from '@/store'
import Masonry from '@/components/masonry/Masonry.vue'

const imageStore = useImageStore()
const sentinelRef = ref(null)

// 列宽随视口变化：大屏更宽的图，手机端保证 3 列
const viewport = ref(typeof window !== 'undefined' ? window.innerWidth : 1200)
const columnWidth = computed(() => {
  const w = viewport.value
  if (w < 400) return 108
  if (w < 640) return 118
  if (w < 768) return 130
  if (w < 1100) return 190
  return 240
})
const gap = computed(() => (viewport.value < 768 ? 8 : 12))

const onResize = () => {
  viewport.value = window.innerWidth
}

// --- 数据处理：缩略图铺网格，原图留给灯箱（full 字段） ---
const items = computed(() => {
  const list = imageStore.imageList || []
  return list.map((item) => {
    const w = Number(item.width) || 200
    const h = Number(item.height) || 200
    return {
      id: item.key,
      img: item.links?.thumbnail_url || item.links?.url,
      full: item.links?.url,
      width: w,
      height: h,
      title: item.origin_name || '未命名图片',
      alt: item.origin_name || ''
    }
  })
})

const hasMore = computed(
  () => imageStore.imagePagination.current_page < imageStore.imagePagination.last_page
)

// --- 拖拽重排：把本地顺序回写到 store，翻页追加时保持用户排序 ---
function onReorder(list) {
  const orderMap = new Map(list.map((item, index) => [item.id, index]))
  imageStore.imageList.sort((a, b) => {
    const ai = orderMap.has(a.key) ? orderMap.get(a.key) : Number.MAX_SAFE_INTEGER
    const bi = orderMap.has(b.key) ? orderMap.get(b.key) : Number.MAX_SAFE_INTEGER
    return ai - bi
  })
}

// --- 无限滚动 ---
let scrollObserver = null
let loadingMore = false

async function loadNextPage() {
  if (loadingMore) return
  const { current_page, last_page } = imageStore.imagePagination
  if (current_page >= last_page) return

  loadingMore = true
  try {
    await imageStore.fetchImagesForPage(current_page + 1)
  } finally {
    loadingMore = false
  }

  // 追加后若哨兵仍在视口附近，继续补页
  await nextTick()
  const el = sentinelRef.value
  if (el && el.getBoundingClientRect().top < window.innerHeight + 600) {
    loadNextPage()
  }
}

onMounted(() => {
  window.addEventListener('resize', onResize, { passive: true })
  if (items.value.length === 0) imageStore.fetchImages()

  scrollObserver = new IntersectionObserver(
    (entries) => {
      if (entries[0].isIntersecting) loadNextPage()
    },
    { rootMargin: '600px 0px' }
  )
  watch(
    sentinelRef,
    (el) => {
      if (!el) return
      scrollObserver?.disconnect()
      scrollObserver?.observe(el)
    },
    { immediate: true, flush: 'post' }
  )
})

onUnmounted(() => {
  window.removeEventListener('resize', onResize)
  if (scrollObserver) scrollObserver.disconnect()
})
</script>

<style scoped>
.photo-wall-wrapper {
  width: 100%;
  min-height: 100%;
  padding: 12px;
  box-sizing: border-box;
  --color: var(--borderLighter);
  background-color: var(--bgPrimary);
  background-image: linear-gradient(0deg, transparent 24%, var(--color) 25%, var(--color) 26%, transparent 27%, transparent 74%, var(--color) 75%, var(--color) 76%, transparent 77%, transparent),
    linear-gradient(90deg, transparent 24%, var(--color) 25%, var(--color) 26%, transparent 27%, transparent 74%, var(--color) 75%, var(--color) 76%, transparent 77%, transparent);
  background-size: 55px 55px;
}

.loading-placeholder {
  padding: 16px;
}

/* 无限滚动哨兵 */
.scroll-sentinel {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 48px;
  color: var(--el-text-color-secondary);
  font-size: 20px;
}

@media (max-width: 768px) {
  .photo-wall-wrapper {
    padding: 6px;
  }
}
</style>
