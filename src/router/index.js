import { createRouter, createWebHistory } from 'vue-router'
import Home from '../views/Home.vue'

// 所有可开关页面：路由只挂一个同步占位组件，真实组件由 App.vue 按开关按需加载。
// vue-router 5 在导航阶段就会解析路由组件；如果把懒加载函数挂在路由上，
// 被关闭的页面也会被下载代码块。统一占位后，开/关由 App.vue 一处控制。
const ToggleablePlaceholder = { name: 'ToggleablePlaceholder', render: () => null }

// 所有可开关页面的真实组件加载器：App.vue 按需渲染、空闲预取共用这一份
export const pageLoaders = {
    '/gomoku': () => import('../views/games/GomokuGame.vue'),
    '/2048': () => import('../views/games/Game2048.vue'),
    '/yang': () => import('../views/games/YangGame.vue'),
    '/score': () => import('../views/games/ScoreSystem.vue'),
    '/live': () => import('../views/games/Live.vue'),
    '/dog': () => import('../views/games/Dog.vue'),
    '/music': () => import('../views/games/Music.vue'),
    '/trees': () => import('../views/games/Trees.vue'),
    '/coaster': () => import('../views/games/DoodleCoaster.vue'),
    '/linerider': () => import('../views/games/LineRider.vue'),
    '/pixel-stack': () => import('../views/games/PixelStack.vue'),
    '/harbor': () => import('../views/games/JellyHarbor.vue'),
    '/snake': () => import('../views/unused/SnakeGame.vue'),
    '/go': () => import('../views/unused/PunigoGame.vue'),
    '/shop': () => import('../views/unused/ShopGame.vue'),
    '/try': () => import('../views/unused/Try.vue'),
    '/people': () => import('../views/unused/People.vue'),
    '/player': () => import('../views/unused/Player.vue'),
    '/spindou': () => import('../views/unused/Spindou.vue'),
    '/garden': () => import('../views/unused/Garden.vue'),
    '/vrview': () => import('../views/unused/VrView.vue'),
}

// 生成一条「可开关」路由：component 恒为同步占位，语义与开关放在 meta 上
const toggleableRoute = (path, name, navKey, extra = {}) => ({
    path,
    name,
    component: ToggleablePlaceholder,
    meta: { toggleable: true, navKey, ...extra }
})

const routes = [
    // ===== 首页 =====
    {
        path: '/',
        name: 'Home',
        component: Home
    },

    // ===== 游戏（默认开启；dog 原菜单未列出） =====
    toggleableRoute('/score', 'Score', 'score'),
    toggleableRoute('/gomoku', 'Gomoku', 'gomoku'),
    toggleableRoute('/2048', 'Game2048', '2048'),
    toggleableRoute('/trees', 'Trees', 'christmasTree'),
    toggleableRoute('/live', 'Love', 'live'),
    toggleableRoute('/coaster', 'Coaster', 'coaster'),
    toggleableRoute('/linerider', 'LineRider', 'lineRider'),
    

    // ===== 设置（导航「设置」栏下，始终可用） =====
    {
        path: '/sets/picture',
        name: 'Picture',
        component: () => import('../views/sets/Picture.vue')
    },
    {
        path: '/sets/habits',
        name: 'Habits',
        component: () => import('../views/sets/Habits.vue')
    },

    // ===== 曾注销的页面：默认关闭，开启前不下载代码块 =====
    toggleableRoute('/coaster', 'Coaster', 'coaster', { defaultEnabled: false, legacy: true }),
    toggleableRoute('/dog', 'Dog', 'dog', { inMenu: false,defaultEnabled: false, legacy: true  }),
    toggleableRoute('/pixel-stack', 'PixelStack', 'pixelStack', { defaultEnabled: false, legacy: true }),
    toggleableRoute('/harbor', 'JellyHarbor', 'jellyHarbor', { defaultEnabled: false, legacy: true }),
     toggleableRoute('/music', 'Music', 'music', { defaultEnabled: false, legacy: true }),
    toggleableRoute('/yang', 'Yang', 'yang', { defaultEnabled: false, legacy: true }),
    toggleableRoute('/snake', 'Snake', 'snake', { defaultEnabled: false, legacy: true }),
    toggleableRoute('/go', 'Go', 'go', { defaultEnabled: false, legacy: true }),
    toggleableRoute('/shop', 'Shop', 'shop', { defaultEnabled: false, legacy: true }),
    toggleableRoute('/try', 'Try', 'try', { defaultEnabled: false, legacy: true }),
    toggleableRoute('/people', 'People', 'people', { defaultEnabled: false, legacy: true }),
    toggleableRoute('/player', 'Player', 'player', { defaultEnabled: false, legacy: true }),
    toggleableRoute('/spindou', 'Spindou', 'spindou', { defaultEnabled: false, legacy: true }),
    toggleableRoute('/garden', 'Garden', 'garden', { defaultEnabled: false, legacy: true }),
    toggleableRoute('/vrview', 'VrView', 'vrview', { defaultEnabled: false, legacy: true }),

    // 旧路径兼容重定向
    { path: '/img', redirect: '/sets/picture' },
]

// 从路由派生「可开关页面」单一数据源：设置页开关、顶栏菜单、渲染拦截共用这份。
// inMenu 标记该页是否在顶栏游戏下拉里显示（dog 有路由但原菜单未列出）。
// defaultEnabled 直接取路由 meta：曾注销页面写了 false，其余默认开启。
const MENU_ORDER = ['/score', '/gomoku', '/2048', '/yang', '/trees', '/music',
    '/live', '/coaster', '/linerider', '/pixel-stack', '/harbor', '/dog',
    '/snake', '/go', '/shop', '/try', '/people', '/player', '/spindou', '/garden', '/vrview']

const menuOrder = (path) => {
    const i = MENU_ORDER.indexOf(path)
    return i < 0 ? MENU_ORDER.length : i
}

export const toggleablePages = routes
    .filter(r => r.meta?.toggleable)
    .map(r => ({
        path: r.path,
        navKey: r.meta.navKey,
        inMenu: r.meta.inMenu !== false,
        defaultEnabled: r.meta.defaultEnabled !== false,
        legacy: r.meta.legacy === true
    }))
    .sort((a, b) => menuOrder(a.path) - menuOrder(b.path))

const router = createRouter({
    history: createWebHistory(),
    routes
})

// ========== 空闲预取已开启页面的模块 ==========
// 首屏渲染完成后预取已开启页面的 chunk，避免第一次点击才下载。
// 被关闭的页面（含默认关闭的注销页）不预取；真实组件均由 App.vue 渲染。

const PREFETCH_CONCURRENCY = 2
let prefetchStarted = false

function scheduleIdle(callback) {
    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
        window.requestIdleCallback(callback, { timeout: 2000 })
    } else {
        setTimeout(callback, 200)
    }
}

export function prefetchRouteModules(isEnabled = () => true) {
    if (prefetchStarted) return
    prefetchStarted = true

    // 省流量/弱网环境下不预取
    const connection = navigator.connection
    if (connection?.saveData || ['slow-2g', '2g'].includes(connection?.effectiveType)) return

    const queue = Object.keys(pageLoaders)
        .filter((path) => isEnabled(path))
        .map((path) => pageLoaders[path])
    if (!queue.length) return

    const worker = () => {
        const loader = queue.shift()
        if (!loader) return Promise.resolve()
        // 单个模块失败不影响后续预取
        return loader().catch(() => {}).then(() => scheduleIdle(worker))
    }

    scheduleIdle(() => {
        for (let i = 0; i < PREFETCH_CONCURRENCY; i++) {
            worker()
        }
    })
}

export default router
