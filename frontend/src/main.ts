import { createApp } from 'vue'

import App from './App.vue'
import router from './router'
import { bootstrap } from './data/local-store'
import './styles/global.css'

// 先打开 IndexedDB 并按断点完成 photo / geo_desc 迁移，再挂载页面，
// 保证现场拍照、地质素描、影像存量交接三个入口读到同一份现行数据。
const boot = document.createElement('div')
boot.id = 'app-boot'
boot.textContent = '正在打开 IndexedDB 并核对影像存量迁移断点…'
Object.assign(boot.style, {
  position: 'fixed',
  inset: '0',
  display: 'grid',
  placeItems: 'center',
  color: '#50665e',
  font: '14px sans-serif',
} as Partial<CSSStyleDeclaration>)
document.body.appendChild(boot)

bootstrap()
  .catch((error) => {
    boot.textContent = `影像存量迁移初始化失败：${error instanceof Error ? error.message : String(error)}`
  })
  .finally(() => {
    boot.remove()
    const app = createApp(App)
    app.use(router)
    app.mount('#app')
  })
