<template>
  <div class="game-wrapper">
    <Joystick />

    <AttackButton @trigger="handleAttack" />

    <div class="canvas-container">
      <TresCanvas window-resize shadows preset="realistic" clear-color="#111">
        <TresPerspectiveCamera :position="[0, 8, 12]" :look-at="[0, 0, 0]" />

        <TresAmbientLight :intensity="1" />
        <TresDirectionalLight :position="[10, 10, 10]" :intensity="2" cast-shadow />

        <Suspense>
          <PhysicsScene>
            <LevelGround :width="100" :length="100" color="#44aa44" />

            <BaseCharacter ref="playerRef" model-path="/models/huohuo/scene.gltf" :position="[0, 5, 0]" />

            <CameraFollow :target="playerRef" />

          </PhysicsScene>
        </Suspense>

        <TresGridHelper :args="[100, 100]" />
      </TresCanvas>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { TresCanvas } from '@tresjs/core'
import PhysicsScene from '../../components/world/PhysicsScene.vue'
import LevelGround from '../../components/world/LevelGround.vue'
import BaseCharacter from '../../components/player/BaseCharacter.vue'
import Joystick from '../../components/play/Joystick.vue'
import CameraFollow from '../../components/world/CameraFollow.vue'
import AttackButton from '../../components/play/AttackButton.vue' // 👈 引入按钮

// 获取人物组件的引用
const playerRef = ref<any>(null)

// 处理攻击逻辑
const handleAttack = () => {
  if (playerRef.value) {

    playerRef.value.triggerAttack()
  }
}

// 全屏 3D 场景在挂载期间锁定页面滚动，离开时恢复，
// 避免脏影响其它需要上下滑动的页面（如图片 / 生活页）。
onMounted(() => document.body.classList.add('player-page-lock'))
onBeforeUnmount(() => document.body.classList.remove('player-page-lock'))
</script>

<style scoped>
.game-wrapper {
  position: absolute;
  top: 0;
  left: 0;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  background-color: #111;
}

.canvas-container {
  width: 100%;
  height: 100%;
  display: block;
}
</style>

<style>
/*
 * 玩家页是全屏 3D 场景，不需要页面滚动。
 * 锁定范围由组件挂载时加在 body 上的 class 决定，
 * 不再用全局 html/body { overflow: hidden } ——
 * 那种写法会在路由预取加载本组件后污染全站，导致图片 / 生活页无法上下滑动。
 */
body.player-page-lock {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
}
</style>