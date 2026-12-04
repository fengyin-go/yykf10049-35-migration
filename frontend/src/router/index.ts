import { createRouter, createWebHistory } from 'vue-router'

import HandoverView from '@/views/HandoverView.vue'
import Overview from '@/views/Overview.vue'
import WorkbenchView from '@/views/WorkbenchView.vue'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'overview', component: Overview },
    // 影像存量交接：照片与地质素描的迁移断点、旧标签核对、旧编号恢复与素描确认
    { path: '/handover', name: 'handover', component: HandoverView },
    { path: '/:moduleKey', name: 'module', component: WorkbenchView, props: true },
  ],
})

export default router
