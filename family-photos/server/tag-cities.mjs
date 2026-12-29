import { readFileSync } from "node:fs";

function readCityOverrides() {
  const overrides = new Map();
  try {
    const source = readFileSync(new URL("./tag-cities.local.json", import.meta.url), "utf8");
    for (const [city, names] of Object.entries(JSON.parse(source))) {
      if (!Array.isArray(names) || !city.trim()) continue;
      for (const name of names) {
        if (typeof name === "string") overrides.set(name, city.trim());
      }
    }
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("无法读取本地标签城市配置，使用默认分组");
  }
  return overrides;
}

const overrides = readCityOverrides();

export function applyTagCities(buffer) {
  if (!overrides.size) return buffer;
  const tags = JSON.parse(buffer.toString("utf8"));
  if (!Array.isArray(tags)) return buffer;
  for (const tag of tags) {
    if (typeof tag?.name !== "string") continue;
    const city = overrides.get(tag.name.replace(/^#/, "").trim());
    if (city) tag.city = city;
  }
  return Buffer.from(JSON.stringify(tags));
}
