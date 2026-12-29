/**
 * UI & 交互防回归守卫（已锁定功能契约）：
 * 1. 图库顶部无「全部/收藏/视频/最近」Tab，仅保留搜索框。
 * 2. 相簿→标签按城市与景点归组，右侧悬浮城市索引条不占横向空间、默认隐藏（滑动浮现）、含滑动高亮胶囊、单分组不渲染。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { buildSync } = require("esbuild");

// 1. 静态检查 tag-browser.css：不占横向空间 + fixed 悬浮 + 默认隐藏 + 胶囊动效 + 减动效降级
const cssPath = path.join(rootDir, "src/styles/tag-browser.css");
const css = fs.readFileSync(cssPath, "utf8");
assert.equal(
  /\.tag-browser\s*\{[^}]*grid-template-columns/s.test(css),
  false,
  "[UI-LOCK] .tag-browser 禁止分栏占位，不得侵占横向卡片空间"
);
assert.match(css, /\.tag-index\s*\{[^}]*position:\s*fixed/s, "[UI-LOCK] .tag-index 必须为 position: fixed 悬浮层");
assert.match(css, /\.tag-index\s*\{[^}]*opacity:\s*0/s, "[UI-LOCK] .tag-index 默认必须隐藏 (opacity: 0)");
assert.match(css, /\.tag-index\s*\{[^}]*pointer-events:\s*none/s, "[UI-LOCK] .tag-index 隐藏时不得拦截点击");
assert.match(css, /\.tag-index\.is-visible/, "[UI-LOCK] .tag-index 必须通过 .is-visible 控制滑动浮现");
assert.match(css, /\.tag-index__pill\s*\{/, "[UI-LOCK] 必须保留 .tag-index__pill 滑动高亮胶囊");
assert.match(css, /prefers-reduced-motion:\s*reduce/, "[UI-LOCK] 必须保留 prefers-reduced-motion 降级");

// 2. SSR 行为校验：图库无顶部 Tab + 相簿标签城市分组与悬浮索引条契约
const { outputFiles } = buildSync({
  stdin: {
    resolveDir: rootDir,
    loader: "tsx",
    contents: `
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { TagsView } from "./src/components/TagsView";
import { TimelineView } from "./src/components/TimelineView";
import { setCachedTags } from "./src/lib/cache";

const storage = { getItem: () => null };
globalThis.window = {
  history: { state: {} },
  localStorage: storage,
  sessionStorage: storage,
  innerWidth: 390,
  innerHeight: 844,
  scrollY: 0,
};

// 2a. 图库顶部锁定：保留搜索框，禁止顶部 4 Tab
for (const [media, title] of Object.entries({ all: "图库", fav: "个人收藏", vid: "视频", recent: "最近添加" })) {
  const html = renderToStaticMarkup(
    <TimelineView title="图库" mediaFilter={media} onOpenSearch={() => {}} initialDays={[]} />
  );
  assert.ok(html.includes(">" + title + "<"), "[UI-LOCK] 图库视图标题缺失: " + title);
  assert.ok(html.includes("library-search-entry"), "[UI-LOCK] 图库顶部搜索框缺失");
  assert.equal(html.includes('role="tablist"'), false, "[UI-LOCK] 图库顶部禁止恢复 Tab 栏");
  assert.equal(html.includes("library-filter-bar"), false, "[UI-LOCK] 图库顶部禁止恢复筛选条");
}

// 2b. 相簿→标签锁定：按城市分组、隐藏已隐藏、悬浮城市索引默认隐藏、单分组不渲染
const sampleNames = ["#拙政园", "故宫", "颐和园", "毕业", "待清理", "张北草原", "考古博物馆", "灵隐寺", "乌镇", "已隐藏"];
setCachedTags(sampleNames.map((name, id) => ({ name, id, count: 1, cover: id + 1 })));

function renderTags(query = "") {
  window.history.state.tagList = { query };
  const html = renderToStaticMarkup(<TagsView onSelect={() => {}} />);
  const navMatch = html.match(/<nav[^>]*class="([^"]*tag-index[^"]*)"[^>]*>(.*?)<\\/nav>/s);
  const navClass = navMatch?.[1] ?? null;
  const navInner = navMatch?.[2] ?? "";
  const items = Array.from(navInner.matchAll(/<button[^>]*>(.*?)<\\/button>/g), (m) => m[1]);
  return { html, navClass, navInner, items };
}

const all = renderTags();
assert.equal(all.navClass, "tag-index", "[UI-LOCK] 城市索引条默认必须隐藏（不含 is-visible）");
assert.ok(all.navInner.includes("tag-index__pill"), "[UI-LOCK] 城市索引条必须包含滑动高亮胶囊");
assert.deepEqual(
  all.items,
  ["回忆", "北京", "苏州", "杭州", "嘉兴", "张家口", "跨城", "整理"],
  "[UI-LOCK] 右侧索引必须按城市及固定分组顺序展示"
);
assert.equal(all.html.includes("已隐藏"), false, "[UI-LOCK] 已隐藏标签不得出现在标签页");

const citySearch = renderTags("北京");
assert.equal(citySearch.navClass, null, "[UI-LOCK] 仅 1 个分组时不渲染悬浮索引条");
assert.ok(citySearch.html.includes("故宫") && citySearch.html.includes("颐和园"), "[UI-LOCK] 搜索城市名应命中该城市下景点标签");
assert.equal(citySearch.html.includes("拙政园"), false, "[UI-LOCK] 搜索城市名不得混入其他城市标签");
`,
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  packages: "external",
  jsx: "automatic",
  loader: { ".css": "empty" },
});

new Function("require", outputFiles[0].text)(require);
console.log("[check-ui-lock] PASS");
