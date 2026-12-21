const PI = Math.PI;
const A = 6378245.0;
const EE = 0.00669342162296594323;

export interface LatLon {
  lat: number;
  lon: number;
}

export function outOfChina(lon: number, lat: number): boolean {
  return lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271;
}

function transformLat(x: number, y: number): number {
  let ret =
    -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(y * PI) + 40.0 * Math.sin((y / 3.0) * PI)) * 2.0) / 3.0;
  ret += ((160.0 * Math.sin((y / 12.0) * PI) + 320.0 * Math.sin((y * PI) / 30.0)) * 2.0) / 3.0;
  return ret;
}

function transformLon(x: number, y: number): number {
  let ret =
    300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(x * PI) + 40.0 * Math.sin((x / 3.0) * PI)) * 2.0) / 3.0;
  ret += ((150.0 * Math.sin((x / 12.0) * PI) + 300.0 * Math.sin((x / 30.0) * PI)) * 2.0) / 3.0;
  return ret;
}

function delta(lat: number, lon: number): LatLon {
  let dLat = transformLat(lon - 105.0, lat - 35.0);
  let dLon = transformLon(lon - 105.0, lat - 35.0);
  const radLat = (lat / 180.0) * PI;
  let magic = Math.sin(radLat);
  magic = 1 - EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / (((A * (1 - EE)) / (magic * sqrtMagic)) * PI);
  dLon = (dLon * 180.0) / ((A / sqrtMagic) * Math.cos(radLat) * PI);
  return { lat: dLat, lon: dLon };
}

/**
 * WGS-84 (照片 EXIF 原始 GPS) -> GCJ-02 (高德地图坐标)
 * 解决国内照片直接叠加高德地图偏移 300~600 米的问题
 */
export function wgs84ToGcj02(point: LatLon): LatLon {
  if (outOfChina(point.lon, point.lat)) return point;
  const d = delta(point.lat, point.lon);
  return { lat: point.lat + d.lat, lon: point.lon + d.lon };
}

/**
 * GCJ-02 (高德地图视野范围) -> WGS-84 (Memories 数据库查询范围)
 * 迭代反解，精度 < 0.5 米
 */
export function gcj02ToWgs84(point: LatLon): LatLon {
  if (outOfChina(point.lon, point.lat)) return point;
  let wgsLat = point.lat;
  let wgsLon = point.lon;
  for (let i = 0; i < 4; i += 1) {
    const gcj = wgs84ToGcj02({ lat: wgsLat, lon: wgsLon });
    wgsLat -= gcj.lat - point.lat;
    wgsLon -= gcj.lon - point.lon;
  }
  return { lat: wgsLat, lon: wgsLon };
}

/**
 * 将高德 Leaflet 视野边界 (GCJ-02) 转换为 Memories 所需的 WGS-84 bounds 字符串
 * Memories 格式: "minLat,maxLat,minLon,maxLon"
 */
export function gcjBoundsToWgsString(
  south: number,
  north: number,
  west: number,
  east: number,
): string {
  const sw = gcj02ToWgs84({ lat: Math.max(-85, south), lon: Math.max(-180, west) });
  const ne = gcj02ToWgs84({ lat: Math.min(85, north), lon: Math.min(180, east) });
  const minLat = Math.max(-90, Math.min(sw.lat, ne.lat));
  const maxLat = Math.min(90, Math.max(sw.lat, ne.lat));
  const minLon = Math.max(-180, Math.min(sw.lon, ne.lon));
  const maxLon = Math.min(180, Math.max(sw.lon, ne.lon));
  return `${minLat.toFixed(6)},${maxLat.toFixed(6)},${minLon.toFixed(6)},${maxLon.toFixed(6)}`;
}
