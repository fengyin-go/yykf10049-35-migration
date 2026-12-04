<template>
  <div class="app-shell">
    <aside class="app-side">
      <h1 class="app-title">野外采样本</h1>
      <nav class="nav-list">
        <RouterLink v-for="item in navItems" :key="item.path" :to="item.path" class="nav-item">
          {{ item.label }}
        </RouterLink>
      </nav>
    </aside>
    <main class="app-main">
      <header class="app-head">
        <span class="head-desc">野外采样员离线记录采样点位和样品编号，封袋后拍照留证，回网后核对本机留存记录并同步提交。</span>
      </header>
      <RouterView :key="$route.path" />
    </main>
  </div>
</template>

<script setup lang="ts">
const navItems = [{ label: "运营概览", path: "/" }, { label: "影像存量交接", path: "/handover" }, { label: "采样点位", path: "/location" }, { label: "样品登记", path: "/specimen" }, { label: "封袋记录", path: "/bag" }, { label: "现场拍照", path: "/photo" }, { label: "路线记录", path: "/route" }, { label: "环境条件", path: "/env_cond" }, { label: "地层描述", path: "/stratum" }, { label: "工具管理", path: "/tool" }, { label: "污染防控", path: "/contamination" }, { label: "流转链条", path: "/chain" }, { label: "标签打印", path: "/label" }, { label: "保存条件", path: "/preserve" }, { label: "出发清单", path: "/checklist" }, { label: "回网同步", path: "/sync" }, { label: "平行样品", path: "/duplicate" }, { label: "盲样插入", path: "/blind" }, { label: "钻孔记录", path: "/borehole" }, { label: "水样采集", path: "/water_sample" }, { label: "气体检测", path: "/gas" }, { label: "地质素描", path: "/geo_desc" }]
</script>
