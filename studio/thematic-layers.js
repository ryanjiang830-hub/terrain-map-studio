import * as THREE from "three";
import {saveBlob} from "./map-exports.js";

export function installThemes({scene,top,modelUrl,metadata,city,sampleSurface,render,annotationScene,getHeightScale,getPixelRatio}) {
  const byId = id=>document.getElementById(id);
  let state = null;
  const overlay = new THREE.Mesh(top,new THREE.MeshBasicMaterial({
    transparent:true,opacity:0.60,depthWrite:false,toneMapped:false,
    polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1
  }));
  overlay.visible = false;
  scene.add(overlay);
  const fireGeometry=new THREE.BufferGeometry();
  const fireMaterial=new THREE.PointsMaterial({color:0xff6d36,size:9,sizeAttenuation:false,
    depthTest:true,depthWrite:false,toneMapped:false});
  fireMaterial.onBeforeCompile=shader=>{
    shader.fragmentShader=shader.fragmentShader.replace("#include <color_fragment>",`
      #include <color_fragment>
      if(length(gl_PointCoord-0.5)>0.5)discard;
    `);
  };
  const firePoints=new THREE.Points(fireGeometry,fireMaterial);
  firePoints.frustumCulled=false;firePoints.visible=false;
  annotationScene.add(firePoints);
  const districtCodes = new Set(city.districts.map(([code])=>code));
  let polygonsPromise;
  function boundaries() {
    if (!polygonsPromise) {
      const url = new URL(modelUrl);
      url.pathname = url.pathname.replace(/\.json$/,".polygons.json");
      polygonsPromise = fetch(url).then(r=>{
        if(!r.ok)throw new Error("人口区划面文件缺失");
        return r.json();
      }).catch(e=>{polygonsPromise=null;throw e;});
    }
    return polygonsPromise;
  }
  function textureFor(data,geometry) {
    const canvas=document.createElement("canvas");
    canvas.width=canvas.height=2048;
    const ctx=canvas.getContext("2d");
    const values=new Map(data.rows.map(row=>[row.code,row.value]));
    const all=[...values.values()];
    const min=Math.min(...all), max=Math.max(...all);
    for(const district of geometry.districts) {
      if(!values.has(district.code))continue;
      const t=max===min?0.5:(values.get(district.code)-min)/(max-min);
      ctx.fillStyle=new THREE.Color("#dbe9a5").lerp(new THREE.Color("#b84120"),t).getStyle();
      for(const polygon of district.polygons) {
        ctx.beginPath();
        for(const ring of polygon) {
          ctx.moveTo(ring[0][0]*2048,ring[0][1]*2048);
          for(const [x,y] of ring.slice(1))ctx.lineTo(x*2048,y*2048);
          ctx.closePath();
        }
        ctx.fill("evenodd");
      }
    }
    const texture=new THREE.CanvasTexture(canvas);
    texture.colorSpace=THREE.SRGBColorSpace;
    return texture;
  }
  async function setTheme(input) {
    if(!input) {
      overlay.visible=false;
      firePoints.visible=false;
      state=null;
      overlay.material.map?.dispose();
      overlay.material.map=null;
      byId("theme-clear").disabled=true;
      byId("theme-status").textContent="专题图层已移除。";
      render();
      return;
    }
    const next=structuredClone(input);
    if(next.kind==="population"){
      if(!city.districts.length)throw new Error("当前城市缺少下辖区划面，暂不能绘制人口分区");
      if(!next.rows.length||next.rows.some(row=>!districtCodes.has(row.code)||!Number.isFinite(row.value)||row.value<0))
        throw new Error("人口数据存在无效代码或数值");
      const tex=textureFor(next,await boundaries());
      overlay.material.map?.dispose();
      overlay.material.map=tex;
      overlay.material.needsUpdate=true;
      overlay.visible=true;
      next.min=Math.min(...next.rows.map(r=>r.value));
      next.max=Math.max(...next.rows.map(r=>r.value));
    }else if(next.kind==="fire"){
      const accepted=[];
      for(const row of next.rows) {
        if(!Number.isFinite(row.longitude)||!Number.isFinite(row.latitude)||Math.abs(row.longitude)>180||Math.abs(row.latitude)>85)
          throw new Error("火点含无效 WGS84 经纬度");
        const position=sampleSurface(row.longitude,row.latitude);
        if(position)accepted.push({...row,position});
      }
      if(!accepted.length)throw new Error("没有火点落在当前市域地形内");
      next.omitted=next.rows.length-accepted.length;
      next.rows=accepted;
      overlay.visible=false;
    }else throw new Error("未知专题类型");
    state=next;
    firePoints.visible=next.kind==="fire";
    if(firePoints.visible)fireGeometry.setAttribute("position",new THREE.BufferAttribute(new Float32Array(next.rows.length*3),3));
    byId("theme-clear").disabled=false;
    byId("theme-status").textContent=next.kind==="population"
      ? `已匹配 ${next.rows.length}/${city.districts.length} 个区划，空缺区保留底图。单位为人。`
      : `已显示 ${next.rows.length} 个火点，忽略市域外 ${next.omitted} 个点。点位表示卫星热异常或导入观测。`;
    render();
  }
  function draw(ctx,width,height) {
    if(!state)return;
    const scale=Math.max(0.7,Math.min(width,height)/1000);
    ctx.save();
    const w=Math.min(width-20,306*scale), x=width-w-14*scale, y=height-91*scale;
    ctx.fillStyle="rgba(9,22,27,.9)";
    ctx.fillRect(x,y,w,79*scale);
    ctx.fillStyle="#f5ecd3";
    ctx.font=`600 ${12*scale}px Microsoft YaHei,sans-serif`;
    ctx.fillText(state.kind==="population"?"人口数（人） · 线性连续色阶":"火点分布 · "+state.rows.length+" 个",x+9*scale,y+18*scale);
    ctx.font=`${10*scale}px Microsoft YaHei,sans-serif`;
    if(state.kind==="population"){
      const gradient=ctx.createLinearGradient(x,0,x+w,0);
      gradient.addColorStop(0,"#dbe9a5");gradient.addColorStop(1,"#b84120");
      ctx.fillStyle=gradient;ctx.fillRect(x+9*scale,y+26*scale,w-18*scale,7*scale);
      ctx.fillStyle="#f5ecd3";
      ctx.fillText(state.min.toLocaleString(),x+9*scale,y+46*scale);
      ctx.textAlign="right";
      ctx.fillText(state.max.toLocaleString(),x+w-9*scale,y+46*scale);
      ctx.textAlign="left";
    }
    ctx.fillStyle="#d1ddd5";
    ctx.fillText(state.source,x+9*scale,y+66*scale,w-18*scale);
    ctx.restore();
  }
  byId("theme-file").onchange=()=>{byId("theme-apply").disabled=!byId("theme-file").files.length;};
  byId("theme-apply").onclick=async()=>{
    const file=byId("theme-file").files[0], source=byId("theme-source").value.trim();
    if(!file||!source){byId("theme-status").textContent="请选择文件并填写来源与统计日期。";return;}
    byId("theme-apply").disabled=true;
    try {
      if(file.size>5*1024*1024)throw new Error("文件超过 5 MB");
      const kind=byId("theme-kind").value;
      const text=await file.text();
      let rows;
      if(/\.geojson$|\.json$/i.test(file.name)){
        if(kind!=="fire")throw new Error("人口分区请使用 code、value CSV");
        const json=JSON.parse(text);
        if(json.type!=="FeatureCollection"||!Array.isArray(json.features))throw new Error("请选择 GeoJSON FeatureCollection");
        if(json.crs&&!/4326|CRS84/i.test(JSON.stringify(json.crs)))throw new Error("火点应使用 WGS84 经纬度");
        rows=json.features.map(f=>{
          if(f.geometry?.type!=="Point")throw new Error("火点 GeoJSON 仅支持 Point");
          if(!Array.isArray(f.geometry.coordinates)||f.geometry.coordinates.length<2
             ||f.geometry.coordinates.slice(0,2).some(v=>typeof v!=="number"||!Number.isFinite(v)))
            throw new Error("火点 GeoJSON 坐标必须是有效数字");
          return {longitude:Number(f.geometry.coordinates[0]),latitude:Number(f.geometry.coordinates[1])};
        });
      }else{
        if(!window.Papa)throw new Error("CSV 解析组件缺失");
        const parsed=window.Papa.parse(text,{header:true,skipEmptyLines:"greedy"});
        if(parsed.errors.length)throw new Error("CSV 格式错误 "+parsed.errors[0].message);
        const required=kind==="population"?["code","value"]:["longitude","latitude"];
        if(!required.every(name=>parsed.meta.fields?.includes(name)))throw new Error("缺少字段 "+required.join("、"));
        rows=parsed.data.map(row=>{
          if(required.some(key=>!String(row[key]??"").trim()))throw new Error("数据行存在空字段");
          return kind==="population"?{code:String(row.code).trim(),value:Number(row.value)}:{longitude:Number(row.longitude),latitude:Number(row.latitude)};
        });
      }
      if(!rows.length||rows.length>1000)throw new Error("文件需包含 1–1000 行数据");
      if(kind==="population"&&new Set(rows.map(r=>r.code)).size!==rows.length)throw new Error("行政代码重复，请先汇总");
      await setTheme({kind,source,rows});
    }catch(error){byId("theme-status").textContent="应用失败。"+error.message+"。原图层仍保留。";}
    finally{byId("theme-apply").disabled=false;}
  };
  byId("theme-clear").onclick=()=>setTheme(null);
  if(city.code==="110000"){
    byId("theme-example").hidden=false;
    byId("population-source").hidden=false;
    byId("theme-example").onclick=async()=>{
      byId("theme-example").disabled=true;
      try{
        const r=await fetch("./beijing-population-2020.csv");
        if(!r.ok)throw new Error("人口样例文件缺失");
        const parsed=window.Papa.parse(await r.text(),{header:true,skipEmptyLines:true});
        const source="北京市统计局第七次全国人口普查，2020-11-01";
        await setTheme({kind:"population",source,rows:parsed.data.map(row=>({code:row.code,value:Number(row.value)}))});
        byId("theme-source").value=source;
        byId("theme-kind").value="population";
      }catch(error){byId("theme-status").textContent=error.message;}
      finally{byId("theme-example").disabled=false;}
    };
  }
  byId("theme-template").onclick=()=>{
    const kind=byId("theme-kind").value;
    const header=kind==="population"?"code,value\n":"longitude,latitude\n";
    saveBlob(new Blob(["\uFEFF"+header],{type:"text/csv;charset=utf-8"}),kind+"-字段模板.csv");
    byId("theme-status").textContent="模板仅含字段名，请填写真实数据。";
  };
  function prepare(width,height) {
    if(state?.kind!=="fire")return;
    const data=fireGeometry.attributes.position;
    state.rows.forEach(({position:[x,y,z]},index)=>data.array.set([x,y*getHeightScale()+0.00035,z],index*3));
    data.needsUpdate=true;
    fireMaterial.size=11*Math.max(0.7,Math.min(width,height)/1000)/getPixelRatio();
  }
  return {setTheme,getTheme:()=>state?structuredClone(state):null,draw,prepare,dispose:()=>{
    overlay.material.map?.dispose();overlay.material.dispose();fireGeometry.dispose();fireMaterial.dispose();
  }};
}
