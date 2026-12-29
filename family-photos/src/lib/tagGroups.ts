const MEMORIES_GROUP = "人物关系与回忆";
const MULTI_CITY_GROUP = "跨城市";
const ORGANIZE_GROUP = "整理与资料";

const LANDMARKS: Record<string, string[]> = {
  北京: [
    "野鸭湖", "七孔桥", "世园公园", "世界公园", "东灵山", "中国共产党历史展览馆",
    "中国工艺美术馆", "中国科学技术馆", "中国航空博物馆", "中央电视塔", "中山公园",
    "五棵松", "亚运村冰屋", "什刹海", "党史展览馆", "八达岭长城", "前门大栅栏",
    "北七家乐园", "北海公园", "十三陵", "南苑森林湿地公园", "司马台长城与古北水镇",
    "合生汇", "四季花海", "回龙观体育文化公园", "国家博物馆", "国家植物园", "圆明园",
    "地坛公园", "大钟寺", "大钟寺博物馆", "天坛公园", "天安门", "奥体中心与鸟巢",
    "奥北森林公园", "奥林匹克森林公园", "宛平城", "居庸关长城", "故宫", "日坛公园",
    "昌平县城", "昌平采摘园", "景山公园", "朝阳公园", "松博物馆", "桃峪口徒步公园",
    "海淀公园", "清河万象汇", "温榆河公园", "温都水城", "潭柘寺", "爨底下村",
    "玉渊潭公园", "王府井", "电影博物馆", "百望山", "紫竹院公园", "莽山森林公园",
    "陶然亭公园", "雁栖湖", "霍营公园", "颐和园", "首钢园", "香山公园", "龙庆峡", "龙潭公园",
  ],
  天津: ["独乐寺", "盘山"],
  上海: ["外滩", "东方明珠"],
  南京: ["夫子庙", "玄武湖"],
  苏州: ["拙政园", "金鸡湖"],
  无锡: ["惠山古镇", "灵山胜境", "蠡湖"],
  杭州: ["千岛湖", "武林门码头（运河）", "灵隐寺", "萧山机场", "西湖"],
  嘉兴: ["乌镇"],
  沈阳: ["九一八纪念馆"],
  济南: ["大明湖"],
  烟台: ["蓬莱阁"],
  临沂: ["金雀山博物馆"],
  洛阳: ["龙门石窟"],
  大同: ["云冈石窟", "北岳恒山与悬空寺"],
  张家口: ["小五台山金河景区", "张北草原", "暖泉古镇", "蔚县一柱香", "蔚县古城", "麻田岭"],
  唐山: ["清东陵"],
  鹰潭: ["龙虎山"],
};

const COMMON_CITIES = [
  ...Object.keys(LANDMARKS), "重庆", "广州", "深圳", "成都",
  "武汉", "西安", "长沙", "青岛", "厦门", "三亚", "大理", "丽江", "桂林", "拉萨",
  "哈尔滨", "大连", "宁波", "福州", "合肥", "郑州",
  "太原", "昆明", "贵阳", "南宁", "海口", "兰州", "银川", "西宁",
  "乌鲁木齐", "呼和浩特", "香港", "澳门", "台北", "东京", "大阪", "京都", "新加坡",
  "首尔", "曼谷", "普吉", "巴厘岛", "巴黎", "伦敦", "罗马", "纽约", "悉尼",
];

const cityByLandmark = new Map<string, string>();
for (const [city, names] of Object.entries(LANDMARKS)) {
  for (const name of names) cityByLandmark.set(name, city);
}

const PLACE_SUFFIX_RE =
  /(?:省|市|区|县|镇|乡|村|公园|乐园|植物园|动物园|湿地|博物馆|美术馆|纪念馆|景区|古镇|古城|长城|广场|码头|机场|车站|湖|山|海|岛|湾|江|河|滩|寺|庙|塔|桥|谷|草原|雪山|温泉|水镇|峡谷)$/;

const MEMORY_RE =
  /时期|求学|大学|毕业|恋爱|婚礼|结婚|生日|周年|春节|中秋|国庆|圣诞|元旦|假期|同学|同事|家$|童年|合影|全家福|幼儿园|小学|中学|艺术照|写真|回忆|百天|满月|抓周|爸爸|妈妈|爷爷|奶奶|外公|外婆|姥爷|姥姥|宝宝|宝贝|亲子|宠物|猫|狗/;

const ORGANIZE_RE = /^(待清理|重要证件|证件|票据|发票|病历|截图|资料|文档|待整理)/;

function category(raw: string, city?: string): string {
  const name = raw.replace(/^#/, "").trim();
  if (ORGANIZE_RE.test(name)) return ORGANIZE_GROUP;
  if (city) return city;
  if (name === "杭州乌镇宁波" || name === "考古博物馆") return MULTI_CITY_GROUP;
  const landmarkCity = cityByLandmark.get(name);
  if (landmarkCity) return landmarkCity;
  if (MEMORY_RE.test(name)) return MEMORIES_GROUP;
  return COMMON_CITIES.find(prefix => name.startsWith(prefix)) ?? MEMORIES_GROUP;
}

export function isLocationTag(name: string): boolean {
  const group = category(name);
  return group !== ORGANIZE_GROUP && (group !== MEMORIES_GROUP || PLACE_SUFFIX_RE.test(name.trim()));
}

export function groupTags<T extends { name: string; city?: string }>(tags: T[]) {
  const groups = new Map<string, T[]>();
  for (const tag of tags) {
    const key = category(tag.name, tag.city);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(tag);
  }
  const order = [MEMORIES_GROUP, ...COMMON_CITIES];
  const rank = (title: string) => {
    if (title === ORGANIZE_GROUP) return order.length + 2;
    if (title === MULTI_CITY_GROUP) return order.length + 1;
    const index = order.indexOf(title);
    return index < 0 ? order.length : index;
  };
  return [...groups].sort(([left], [right]) => rank(left) - rank(right));
}

export function tagIndexLabel(title: string) {
  if (title === MEMORIES_GROUP) return "回忆";
  if (title === MULTI_CITY_GROUP) return "跨城";
  if (title === ORGANIZE_GROUP) return "整理";
  return title;
}
