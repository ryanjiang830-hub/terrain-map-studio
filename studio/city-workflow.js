const byId = id => document.getElementById(id);
const [response, nationalResponse, modelsResponse, updatesResponse] = await Promise.all([
  fetch("./cities.json"), fetch("./national-catalogue.json"), fetch("./national-models.json"),fetch("./region-updates.json")
]);
if (!response.ok) throw new Error("城市目录无法加载。");
const pilots = await response.json();
const expanded = modelsResponse.ok ? await modelsResponse.json() : [];
const catalogue = [...pilots,...expanded.filter(item=>item.runtime===false&&!pilots.some(p=>p.code===item.code))];
export {catalogue};
const national = nationalResponse.ok ? await nationalResponse.json() : [];
const updates=updatesResponse.ok?await updatesResponse.json():{regions:{}};
const municipalityCodes = new Set([11,12,31,50]);
const provinces = national.map(province => {
  if (municipalityCodes.has(province.c)) {
    const districts = province.ch.flatMap(group => group.ch ?? []);
    return {name:province.n, places:[{code:province.c + "0000", name:province.n, districts}]};
  }
  return {name:province.n, code:province.c + "0000", places:province.ch.map(place => ({
    code:place.c.padEnd(6,"0"), name:place.n, districts:place.ch ?? []
  }))};
});
const reference = new Map(provinces.flatMap(province => province.places.map(place => [place.code,place])));
const provinceReference = new Map(provinces.filter(province => province.code).map(province => [province.code,province]));
const params = new URLSearchParams(location.search);
const requestedCity = params.get("city");
export const city = catalogue.find(entry => entry.code === (requestedCity ?? "110000")) ?? catalogue[0];
if (!city) throw new Error("暂无已构建的地形模型。请先运行数据构建步骤，或打开在线演示。");
export const view = params.get("view") === "north" ? "north" : "relief";
const requestedHeight = Number(params.get("height"));
const validHeight = requestedHeight >= 1 && requestedHeight <= 20 && Number.isInteger(requestedHeight * 2);
export const terrainMode = ["enhanced","actual","custom"].includes(params.get("terrain"))
  ? params.get("terrain") : validHeight&&requestedHeight>1 ? "custom" : "actual";
export const height = terrainMode === "actual" ? 1 : validHeight ? requestedHeight : 1;
export const labelCodes = new Set(params.has("apply") ? params.getAll("district") : city.districts.map(([code]) => code));
export const cityTitle = city.name + "行政区划与地形";
export const boundaryCredit = (city.boundaryCredit ?? "geoBoundaries / © OpenStreetMap contributors（2017，ODbL）")+(updates.regions[city.code]?.boundaryWarning?"；"+updates.regions[city.code].boundaryWarning:"");
export const imageryCredit = "EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016) · CC BY 4.0";
export const subtitle = (city.districts.length ? city.districts.length + (city.level==="province"?" 个下辖地区":" 个下辖区划") : "全域范围 · 未提供下一级边界")+(updates.regions[city.code]?.boundaryWarning?" · 区界含旧划分":"");

function showRegionUpdate(code) {
  const box=byId("region-update"),info=updates.regions[code];box.replaceChildren();box.hidden=!info;
  if(!info)return;
  box.append(info.note+" ");
  if(info.latestUnits)box.append("已核验变更："+info.latestUnits.map(([code,name])=>name+" "+code).join("、")+"。 ");
  const link=document.createElement("a");link.href=info.url;link.target="_blank";link.rel="noopener";link.textContent="核验来源";box.append(link);
}

function renderOptions(entry) {
  const options = byId("district-options");
  options.replaceChildren();
  byId("district-summary").textContent = entry.districts.length
    ? `下辖区划与标注（${entry.districts.length} 个）`
    : `下级名录（${entry.towns?.length??0} 个）`;
  byId("district-note").textContent = entry.districts.length
    ? "勾选需要标注的下辖地区。图幅采用所选地区的完整外边界，保留所有内部区界。"
    : entry.code==="441900"?"东莞无县级下辖单位，当前可绘制市域。镇街边界暂缺，以下仅列官方名录。":"当前可绘制全域外轮廓，数据源未提供可用的下一级边界。";
  if(entry.districts.length&&entry.boundaryCoverage!=null&&entry.boundaryCoverage<0.985)
    byId("district-note").textContent+=" 数据源的下级区界未覆盖全部区域，缺失部分保留底图，不补造区界。";
  for (const [code, name] of entry.districts) {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.name = "district";
    input.value = code;
    input.checked = entry !== city || labelCodes.has(code);
    label.append(input, name);
    options.append(label);
  }
  for (const name of entry.towns ?? []) {
    const span = document.createElement("span");
    span.textContent = name;
    options.append(span);
  }
}

const select = byId("city");
const ready = new Map(catalogue.map(entry => [entry.code,entry]));
const readyGroup = document.createElement("optgroup");
readyGroup.label = "已缓存 · 可制图";
for (const entry of catalogue) readyGroup.append(new Option(entry.name,entry.code));
select.append(readyGroup);
for (const province of provinces) {
  const group = document.createElement("optgroup");
  group.label = province.name + " · 名录查询";
  if (province.code&&!ready.has(province.code)) group.append(new Option(province.name + "全域",province.code));
  for (const place of province.places) {
    if (!ready.has(place.code)) group.append(new Option(place.name,place.code));
  }
  if (group.children.length) select.append(group);
}
byId("city-coverage").textContent = national.length
  ? `${catalogue.length} 个地区可制图 · 省域 / 地市 / 省直管地区`
  : `可制图 ${catalogue.length} 个 · 全国名录暂不可用`;
select.value = city.code;
select.disabled = false;
const searchInput = byId("city-search");
const searchStatus = byId("city-search-status");
const provinceNames = new Map(national.map(province => [String(province.c), province.n]));
let searchMatches = [];
searchInput.oninput = () => {
  const search = searchInput.value.trim().toLowerCase();
  searchMatches = [];
  for (const group of select.children) {
    let shown = 0;
    for (const option of group.children) {
      const province = provinceNames.get(option.value.slice(0,2)) ?? "";
      const matches = `${option.textContent} ${option.value} ${province}`.toLowerCase().includes(search);
      option.hidden = !matches && option.value !== select.value;
      if (!option.hidden) shown++;
      if (matches && search) searchMatches.push(option);
    }
    group.hidden = !shown;
  }
  searchStatus.hidden = !search;
  searchStatus.textContent = searchMatches.length
    ? `找到 ${searchMatches.length} 项。按回车选择首项，或展开地区列表。`
    : "未找到地区，请试试完整名称或行政代码。";
};
searchInput.onkeydown = event => {
  if (event.key !== "Enter" || event.isComposing) return;
  event.preventDefault();
  if (!searchMatches.length) return;
  const exact = searchMatches.find(option => [option.value,option.textContent].includes(searchInput.value.trim()));
  select.value = (exact ?? searchMatches[0]).value;
  select.dispatchEvent(new Event("change"));
};
for (const [id, checked] of [["select-all",true],["select-none",false]]) {
  byId(id).onclick = () => {
    for (const input of byId("district-options").querySelectorAll("input")) input.checked = checked;
  };
}
select.onchange = () => {
  showRegionUpdate(select.value);
  const entry = ready.get(select.value);
  byId("build-map").disabled = !entry;
  byId("district-details").open = true;
  if (!entry) {
    const place = reference.get(select.value);
    const province = provinceReference.get(select.value);
    byId("district-summary").textContent = (province ?? place).name + "下辖名录";
    byId("district-note").textContent = "该地区暂无可核实的完整行政边界，暂不出图。不会用地点点位、旧镇范围或矩形代替市域。";
    const options = byId("district-options");
    const names = updates.regions[select.value]?.townships?.map(([code,name])=>name+" · "+code) ?? (province ? province.places.map(item => item.name) : place.districts.map(district => district.n));
    options.replaceChildren(...names.map(name => {
      const label = document.createElement("span");
      label.textContent = name;
      return label;
    }));
    byId("prompt-note").textContent = "";
    return;
  }
  renderOptions(entry);
  byId("prompt-note").textContent = "点击生成以应用新选项。";
};
byId("view-mode").value = view;
byId("scale").value = height;
byId("ratio").value = height + "×";
byId("terrain-mode").value = terrainMode;
byId("build-map").disabled = false;
renderOptions(city);
showRegionUpdate(city.code);
if (requestedCity && requestedCity !== city.code) {
  if ([...select.options].some(option => option.value === requestedCity)) {
    select.value = requestedCity;
    select.dispatchEvent(new Event("change"));
  }
  searchStatus.hidden = false;
  searchStatus.textContent = `链接中的地区暂无可用模型，地图显示 ${city.name}。`;
}
if (!city.districts.length) {
  for (const key of document.querySelectorAll("[data-district-key]")) key.hidden = true;
}
if (!city.districts.some(([code]) => labelCodes.has(code))) {
  for (const key of document.querySelectorAll("[data-label-key]")) key.hidden = true;
}
byId("map-title").textContent = cityTitle;
byId("map-subtitle").textContent = subtitle;
byId("scene").setAttribute("aria-label",city.name + "行政区划地形");
byId("sources").textContent = `区界：${boundaryCredit}。区划名录：${city.catalogue}。影像：Sentinel‑2 2016（CC BY 4.0）。地形：${city.dem}。Web Mercator（EPSG:3857）。数据不等同于现势法定界线。`;
const labelNames = city.districts.filter(([code]) => labelCodes.has(code)).map(([,name]) => name);
let promptStyle;
export function updatePrompt(currentView, currentHeight, style) {
  if(style)promptStyle=style;
  byId("render-prompt").value = [
  `生成「${cityTitle}」专题图。采用${currentView === "north" ? "正北俯视" : "悬浮立体斜俯视"}，高程比例 ${currentHeight}×，展示全域范围。`,
  labelNames.length ? "将这些地名均匀分布在地形外围，用浅色引线指向区内标注点：" + labelNames.join("、") + "。" : "本图不绘制区县名称。",
  `使用 ${city.dem}、2016 年 Sentinel‑2 真彩影像；区界来源为 ${boundaryCredit}。保留外轮廓和实际地物位置。`,
  "加入指南针、区划图例、投影、高程比例和数据来源。俯视图加参考比例尺。地形侧壁采用不规则的示意岩层。",
  promptStyle?`展示风格：${promptStyle.style==="cinematic"?"深蓝背景、暖色主光、冷色补光与柔和落影":"浅色地图集"}；主光方向 ${promptStyle.lightAngle}°，强度 ${promptStyle.lightStrength}%；地表 ${promptStyle.surface==="imagery"?"原始影像":promptStyle.surface==="elevation"?"按原始DEM米值海拔设色":"影像叠加海拔色"}。保持真实地物与区划位置，不能将示意侧壁当作地下地质。`:""
].join("\n");
}
updatePrompt(view,height);
byId("copy-render-prompt").onclick = async () => {
  try {
    await navigator.clipboard.writeText(byId("render-prompt").value);
    byId("prompt-note").textContent = "已复制。";
  } catch {
    byId("render-prompt").select();
    byId("prompt-note").textContent = "浏览器限制了剪贴板，请复制选中的提示词。";
  }
};
