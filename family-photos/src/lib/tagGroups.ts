const memories = "人物关系与回忆";
const places: Record<string, string> = {
  北京: "野鸭湖 七孔桥 世园公园 世界公园 东灵山 中国共产党历史展览馆 中国工艺美术馆 中国科学技术馆 中国航空博物馆 中央电视塔 中山公园 五棵松 亚运村冰屋 什刹海 体育公园 党史展览馆 八达岭长城 前门大栅栏 北七家乐园 北海公园 十三陵 南苑森林湿地公园 司马台长城与古北水镇 合生汇 四季花海 回龙观体育文化公园 国家博物馆 国家植物园 圆明园 地坛公园 大钟寺 大钟寺博物馆 大钟寺开放日 天坛公园 天安门 奥体中心与鸟巢 奥北森林公园 奥林匹克森林公园 宛平城 居庸关长城 故宫 日坛公园 旧BHG 昌平县城 昌平采摘园 景山公园 朝阳公园 松博物馆 桃峪口徒步公园 海底世界 海淀公园 清河万象汇 温榆河公园 温都水城 潭柘寺 爨底下村 玉渊潭公园 王府井 电影博物馆 百望山 紫竹院公园 绿洲水乡养生园（白各庄） 考古博物馆 自行车专用道起点 莽山森林公园 西三旗 陶然亭公园 雁栖湖 霍营公园 颐和园 首钢园 香山公园 龙华园 龙庆峡 龙潭公园 庙会 26年庙会",
  天津: "独乐寺 盘山",
  上海: "",
  南京: "夫子庙 玄武湖",
  苏州: "拙政园 金鸡湖",
  无锡: "惠山古镇 灵山胜境 蠡湖",
  杭州: "千岛湖 武林门码头（运河） 灵隐寺 萧山机场",
  嘉兴: "乌镇",
  沈阳: "九一八纪念馆",
  济南: "大明湖",
  烟台: "蓬莱阁",
  临沂: "金雀山博物馆",
  洛阳: "",
  大同: "云冈石窟 北岳恒山与悬空寺",
  张家口: "小五台山金河景区 张北草原 暖泉古镇 蔚县一柱香 蔚县古城 麻田岭",
  唐山: "",
  鹰潭: "龙虎山",
};

const cities = Object.keys(places);
const cityByPlace = new Map<string, string>();
for (const [city, names] of Object.entries(places)) {
  for (const name of names.split(" ").filter(Boolean)) cityByPlace.set(name, city);
}

function category(raw: string) {
  const name = raw.replace(/^#/, "").trim();
  if (/^(待清理|重要证件)/.test(name)) return "整理与资料";
  if (name === "杭州乌镇宁波" || name === "考古博物馆") return "跨城市";
  if (/时期|求学|大学时代|恋爱|毕业|婚|同学|同事|家$|童年|合影|幼儿园|艺术照|回忆|全家福|父女|母女|奶奶|姥爷|百天|满月/.test(name)) return memories;
  return cityByPlace.get(name) ?? cities.find(city => name.startsWith(city)) ?? memories;
}

export function isLocationTag(name: string) {
  const group = category(name);
  return group === "跨城市" || cities.includes(group);
}

export function groupTags<T extends { name: string }>(tags: T[]) {
  const groups = new Map<string, T[]>();
  for (const tag of tags) {
    const key = category(tag.name);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(tag);
  }
  const order = [memories, ...cities, "跨城市", "整理与资料"];
  return [...groups].sort(([a], [b]) => order.indexOf(a) - order.indexOf(b));
}
