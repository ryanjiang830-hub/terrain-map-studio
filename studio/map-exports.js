import {city,labelCodes,catalogue} from "./city-workflow.js";

export const sizes = {
  portrait: [1800,2156], wide:[1920,1080], square:[1800,1800], a4:[2480,3508]
};
export function saveBlob(blob,name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url),10000);
}
export async function encodeMap(canvas,format) {
  if (format === "pdf") {
    if (!window.jspdf) throw new Error("PDF 组件缺失，请检查 lib 文件。");
    const {jsPDF} = window.jspdf;
    const width = 210;
    const height = width * canvas.height / canvas.width;
    const pdf = new jsPDF({orientation:height>=width?"portrait":"landscape",unit:"mm",format:[width,height],compress:true});
    pdf.setProperties({title:city.name + "专题地图",creator:"地形制图工作台"});
    pdf.addImage(canvas,"PNG",0,0,width,height,undefined,"FAST");
    return pdf.output("blob");
  }
  return new Promise((resolve,reject) => canvas.toBlob(blob => {
    if (blob) resolve(blob);
    else reject(new Error("PNG 编码失败。"));
  },"image/png"));
}
export function installBatch(api) {
  const byId = id => document.getElementById(id);
  const batchList = byId("batch-cities");
  function updateSelection() {
    const query = byId("batch-search").value.trim().toLowerCase();
    let matches = 0;
    let selected = 0;
    for (const label of batchList.children) {
      const checkbox = label.firstElementChild;
      label.hidden = !`${label.textContent} ${checkbox.value}`.toLowerCase().includes(query);
      if (!label.hidden) matches++;
      if (checkbox.checked) selected++;
    }
    byId("batch-selection").textContent = `显示 ${matches} 项 · 已选 ${selected} 项`;
  }
  byId("batch-search").oninput = updateSelection;
  batchList.onchange = updateSelection;
  Promise.resolve(catalogue).then(cities => {
    const container = byId("batch-cities");
    for (const item of cities) {
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = item.code;
      checkbox.checked = item.code === city.code;
      label.append(checkbox,item.name);
      container.append(label);
    }
    updateSelection();
    byId("batch-export").disabled = false;
  }).catch(() => {byId("export-status").textContent="批量城市目录读取失败。";});
  byId("batch-export").onclick = async () => {
    const codes = [...byId("batch-cities").querySelectorAll("input:checked")].map(input=>input.value);
    if (!codes.length) {byId("export-status").textContent="请至少选择一个城市。";return;}
    const format = byId("export-format").value;
    const size = byId("export-size").value;
    const view = byId("batch-view").value;
    const height = Number(byId("scale").value);
    const terrain = api.getReliefState().mode;
    const framing=byId("export-framing").value;
    const style = api.getStyleState();
    if (!window.JSZip) {byId("export-status").textContent="ZIP 组件缺失。";return;}
    const zip = new window.JSZip();
    const manifest = [];
    byId("batch-export").disabled = true;
    try {
      for (const [index,code] of codes.entries()) {
        byId("export-status").textContent = `正在生成 ${index+1}/${codes.length}，城市代码 ${code}…`;
        const frame = document.createElement("iframe");
        // Keep the renderer in a real viewport while avoiding visible overlap.
        frame.style.cssText = "position:fixed;left:-10000px;top:0;width:1200px;height:900px;border:0";
        frame.setAttribute("aria-hidden","true");
        frame.tabIndex = -1;
        const url = new URL("./relief.html",location.href);
        url.search = new URLSearchParams({city:code,view,terrain}).toString();
        url.searchParams.set("style",style.style);
        url.searchParams.set("surface",style.surface);
        url.searchParams.set("light",String(style.lightAngle));
        url.searchParams.set("strength",String(style.lightStrength));
        if(terrain==="custom")url.searchParams.set("height",String(height));
        if(code===city.code) {
          url.searchParams.set("apply","1");
          for(const selected of labelCodes)url.searchParams.append("district",selected);
        }
        frame.src = url.href;
        let timeout;
        try {
          await new Promise((resolve,reject)=>{
            frame.onload = resolve;
            frame.onerror = ()=>reject(new Error("城市页面加载失败"));
            timeout = setTimeout(()=>reject(new Error("城市页面加载超时")),45000);
            document.body.append(frame);
          }).finally(()=>clearTimeout(timeout));
          const map = await new Promise((resolve,reject)=>{
            const start = performance.now();
            const poll = () => {
              if (frame.contentWindow.terrainStudio) {resolve(frame.contentWindow.terrainStudio);return;}
              const error = frame.contentDocument.querySelector("#relief-status")?.textContent;
              if (error?.startsWith("出图失败")) {reject(new Error(error));return;}
              if (performance.now()-start>45000) {reject(new Error("城市渲染超时"));return;}
              setTimeout(poll,150);
            };
            poll();
          });
          const topic = code === city.code ? api.getTheme() : null;
          if (topic) await map.setTheme(topic);
          const result = await map.exportMap({size,format,framing});
          const name = code + "-" + map.cityName + "." + format;
          zip.file(name,new Uint8Array(await result.arrayBuffer()));
          const state=map.getReliefState();
          manifest.push({cityCode:code,name,theme:!!topic,size,format,framing,heightScale:state.heightScale,terrainMode:state.mode,renderStyle:map.getStyleState()});
        } finally {
          frame.contentWindow.terrainStudio?.dispose();
          frame.remove();
        }
      }
      zip.file("manifest.json",JSON.stringify(manifest,null,2));
      const blob = await zip.generateAsync({type:"blob",compression:"DEFLATE"});
      saveBlob(blob,"专题地图-"+codes.length+"城.zip");
      byId("export-status").textContent = "已生成 ZIP，共 "+codes.length+" 张专题图。";
    } catch (error) {
      byId("export-status").textContent = error.message + "。请重试，已生成的中间文件未作为完整批次交付。";
    } finally { byId("batch-export").disabled = false; }
  };
}
