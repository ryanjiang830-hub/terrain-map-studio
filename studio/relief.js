import * as THREE from "three";
import {OrbitControls} from "three/addons/controls/OrbitControls.js";
import {city, cityTitle, view, terrainMode, labelCodes, subtitle, boundaryCredit, imageryCredit, updatePrompt} from "./city-workflow.js";
import {encodeMap, saveBlob, sizes, installBatch} from "./map-exports.js";
import {installThemes} from "./thematic-layers.js";
import {installViewport} from "./viewport-controls.js";
import {installElevationColours} from "./elevation-colors.js";

const byId = id => document.getElementById(id);
const host = byId("scene");
let cityColor = "#bfd2b6";
let districtColor = "#dec68a";
const markerColor = "#fff2bf";
let ink = "#eee5c9";
let mutedInk="#b5c7bf",panelColor="rgba(15,34,44,.9)",footerColor="#10232d";
const styleParams=new URLSearchParams(location.search);
const styleState={style:styleParams.get("style")==="atlas"?"atlas":"cinematic",
  surface:["imagery","elevation","blend"].includes(styleParams.get("surface"))?styleParams.get("surface"):"blend",
  lightAngle:styleParams.has("light")&&Number.isFinite(Number(styleParams.get("light")))?Number(styleParams.get("light")):315,lightStrength:Number(styleParams.get("strength"))||110};
styleState.lightAngle=THREE.MathUtils.clamp(styleState.lightAngle,0,360);
styleState.lightStrength=THREE.MathUtils.clamp(styleState.lightStrength,60,160);
let activeBoundaryStyle;
let viewOriginY=0;
let themes;
let viewportControls;
const modelUrl = new URL(city.model, import.meta.url);
const metadataResponse = await fetch(modelUrl);
if (!metadataResponse.ok) throw new Error("城市模型暂缺，需先构建区划、DEM 和影像缓存。");
const metadata = await metadataResponse.json();
const meshUrl = new URL(modelUrl);
meshUrl.pathname = meshUrl.pathname.replace(/\.json$/, ".bin");
const [meshResponse, districtResponse] = await Promise.all([
  fetch(meshUrl), fetch(new URL(metadata.districts.file, modelUrl))
]);
if (!meshResponse.ok || !districtResponse.ok) throw new Error("模型网格或区划文件缺失，请重新构建缓存。");
const binary = await meshResponse.arrayBuffer();
const districtData = await districtResponse.json();
const sourceCodes = new Set(districtData.markers.map(marker => String(marker.code)));
if (sourceCodes.size !== city.districts.length || city.districts.some(([code]) => !sourceCodes.has(code))) {
  throw new Error("区划模型与城市名录不一致，请更新本地数据。");
}
const visibleMarkers = districtData.markers.filter(marker => labelCodes.has(String(marker.code)));
const [west, south, east, north] = metadata.boundary.wgs84Bounds;
const toRad = Math.PI / 180;
const mercatorY = lat => Math.asinh(Math.tan(lat * toRad));
const southY = mercatorY(south);
const northY = mercatorY(north);
const groundMetresPerUnit = 6378137 * Math.max((east - west) * toRad, northY - southY)
  / Math.cosh((southY + northY) / 2);
const mapSpan = Math.max((east - west) * toRad, northY - southY);
const [vertexCount, indexCount, edgeCount] = new Uint32Array(binary, 0, 3);
const sourcePositions = new Float32Array(binary, 12, vertexCount * 3);
let sourceMinY=Infinity,sourceMaxY=-Infinity;
for(let i=1;i<sourcePositions.length;i+=3) {
  sourceMinY=Math.min(sourceMinY,sourcePositions[i]);
  sourceMaxY=Math.max(sourceMaxY,sourcePositions[i]);
}
// Match about one eighth of the city width to its real elevation range. Keep low-relief
// cities bounded so small DEM fluctuations cannot become invented mountain ranges.
const recommendedScale=Math.max(2,Math.min(20,Math.round(0.125/Math.max(sourceMaxY-sourceMinY,1e-8))));
if(terrainMode==="enhanced")byId("scale").value=recommendedScale;
const uvs = new Float32Array(binary, 12 + sourcePositions.byteLength, vertexCount * 2);
const indices = new Uint32Array(binary, 12 + sourcePositions.byteLength + uvs.byteLength, indexCount);
const edges = new Uint32Array(binary, 12 + sourcePositions.byteLength + uvs.byteLength + indices.byteLength, edgeCount);

const scene = new THREE.Scene();
const camera = new THREE.OrthographicCamera(-0.7, 0.7, 0.7, -0.7, 0.1, 12);
const renderer = new THREE.WebGLRenderer({alpha:true, antialias:true, preserveDrawingBuffer:true});
renderer.setClearColor(0x000000, 0);
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.25;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.VSMShadowMap;
host.appendChild(renderer.domElement);
const labels = document.createElement("canvas");
labels.id = "district-labels";
labels.setAttribute("aria-hidden", "true");
host.appendChild(labels);

const control = new OrbitControls(camera, renderer.domElement);
control.enablePan = false;
control.minZoom = 0.5;
control.maxZoom = 2.8;
control.minPolarAngle = 0;
control.maxPolarAngle = 1.52;
const sky = new THREE.HemisphereLight(0xf1f5eb, 0x9b967d, 1.8);
scene.add(sky);
const sun = new THREE.DirectionalLight(0xfff4df, 2.4);
sun.position.set(-0.9, 1.6, 0.95);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
sun.shadow.radius=3;
sun.shadow.blurSamples=8;
Object.assign(sun.shadow.camera, {left:-0.8, right:0.8, top:0.8, bottom:-0.8, near:0.1, far:4});
sun.shadow.bias = -0.00002;
sun.shadow.normalBias = 0.00012;
scene.add(sun);
const fill = new THREE.DirectionalLight(0xd6e6ef, 0.65);
fill.position.set(1.1, 0.6, 0.9);
scene.add(fill);
const rim=new THREE.DirectionalLight(0xffd5a1,1.2);
scene.add(rim);
for(const light of [sun,fill,rim])scene.add(light.target);
// A display plinth/background only; it is excluded from geographic occlusion.
const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(8,8),new THREE.ShadowMaterial({
  color:0x405849,opacity:0.22,depthWrite:false
}));
backdrop.rotation.x=-Math.PI/2;
backdrop.position.y=-0.075;
backdrop.receiveShadow=true;
// VSM includes receivers in its shadow pass. The display floor must receive the
// terrain's shadow without writing its own huge plane into the shadow texture.
backdrop.customDepthMaterial=new THREE.MeshDepthMaterial({colorWrite:false,depthWrite:false});
backdrop.renderOrder=-10;
scene.add(backdrop);

const imagery = await new THREE.TextureLoader().loadAsync(new URL(metadata.imagery.file, modelUrl).href)
  .catch(() => { throw new Error("卫星影像文件缺失或无法读取，请重新构建影像缓存。"); });
imagery.colorSpace = THREE.SRGBColorSpace;
imagery.anisotropy = renderer.capabilities.getMaxAnisotropy();
const positions = new Float32Array(sourcePositions);
const top = new THREE.BufferGeometry();
top.setAttribute("position", new THREE.BufferAttribute(positions, 3));
top.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
top.setIndex(new THREE.BufferAttribute(indices, 1));
const reliefScale = {value:1};
const surfaceMaterial = new THREE.MeshStandardMaterial({map:imagery, roughness:0.96});
if (metadata.surfaceNormals) {
  const normalMap = await new THREE.TextureLoader().loadAsync(new URL(metadata.surfaceNormals.file,modelUrl).href)
    .catch(() => { throw new Error("DEM 地表法线缓存缺失，请重新生成地形缓存。"); });
  normalMap.colorSpace = THREE.NoColorSpace;
  normalMap.anisotropy = imagery.anisotropy;
  surfaceMaterial.normalMap = normalMap;
  surfaceMaterial.normalMapType = THREE.ObjectSpaceNormalMap;
  surfaceMaterial.onBeforeCompile = shader => {
    shader.uniforms.reliefScale = reliefScale;
    // The normal image stores DEM slopes at 1x. Match the selected vertical scale.
    const normalChunk = THREE.ShaderChunk.normal_fragment_maps.replace(
      "normal = normalize( normalMatrix * normal );",
      "normal.xz *= reliefScale;\nnormal = normalize( normalMatrix * normal );"
    );
    shader.fragmentShader = "uniform float reliefScale;\n" + shader.fragmentShader.replace(
      "#include <normal_fragment_maps>", "vec3 meshNormal = normal;\n" + normalChunk + "\nnormal = normalize(mix(meshNormal,normal,0.30));"
    );
  };
}
const elevationDisplay=installElevationColours({geometry:top,material:surfaceMaterial,sourcePositions,metresPerUnit:groundMetresPerUnit,mode:styleState.surface});
const surface = new THREE.Mesh(top,surfaceMaterial);
surface.castShadow = surface.receiveShadow = true;
scene.add(surface);

function districtTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 4096;
  const ctx = canvas.getContext("2d");
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  for (const line of districtData.lines) {
    ctx.moveTo(line[0][0] * canvas.width, line[0][1] * canvas.height);
    for (const [u, v] of line.slice(1)) ctx.lineTo(u * canvas.width, v * canvas.height);
  }
  ctx.strokeStyle = "rgba(20,25,23,.82)";
  ctx.lineWidth = 10;
  ctx.stroke();
  ctx.strokeStyle = districtColor;
  ctx.lineWidth = 3.8;
  ctx.stroke();
  ctx.beginPath();
  for (let i = 0; i < edges.length; i += 2) {
    const a = edges[i] * 2;
    const b = edges[i + 1] * 2;
    ctx.moveTo(uvs[a] * canvas.width, (1 - uvs[a + 1]) * canvas.height);
    ctx.lineTo(uvs[b] * canvas.width, (1 - uvs[b + 1]) * canvas.height);
  }
  ctx.strokeStyle = "#173432";
  ctx.lineWidth = 10;
  ctx.stroke();
  ctx.strokeStyle = cityColor;
  ctx.lineWidth = 5.2;
  ctx.stroke();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = imagery.anisotropy;
  return texture;
}
const districtLines = new THREE.Mesh(top, new THREE.MeshBasicMaterial({
  map: districtTexture(), transparent: true, toneMapped: false, depthWrite: false, depthTest:true,
  polygonOffset: true, polygonOffsetFactor: -0.4, polygonOffsetUnits: -0.4
}));
scene.add(districtLines);

function makeRockMaterial() {
  const material = new THREE.MeshStandardMaterial({roughness:0.94, side:THREE.DoubleSide});
  material.onBeforeCompile = shader => {
    shader.uniforms.rockSeed = {value: (Number(city.code) % 997) * 0.037};
    shader.vertexShader = "varying vec3 vRock;\n" + shader.vertexShader.replace(
      "#include <begin_vertex>", "#include <begin_vertex>\nvRock = position;"
    );
    shader.fragmentShader = `
      uniform float rockSeed;
      varying vec3 vRock;

      float rockHash(vec3 p) {
        p = fract(p * vec3(0.1031, 0.11369, 0.13787));
        p += dot(p, p.yzx + 19.19 + rockSeed);
        return fract((p.x + p.y) * p.z);
      }

      float rockNoise(vec3 p) {
        vec3 i = floor(p);
        vec3 f = fract(p);
        vec3 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(mix(rockHash(i), rockHash(i + vec3(1,0,0)), u.x),
              mix(rockHash(i + vec3(0,1,0)), rockHash(i + vec3(1,1,0)), u.x), u.y),
          mix(mix(rockHash(i + vec3(0,0,1)), rockHash(i + vec3(1,0,1)), u.x),
              mix(rockHash(i + vec3(0,1,1)), rockHash(i + vec3(1,1,1)), u.x), u.y), u.z);
      }
    ` + shader.fragmentShader.replace("#include <color_fragment>", `
      #include <color_fragment>
      vec3 p = vRock + vec3(rockSeed, 0.0, -rockSeed);
      float tilt = 0.042 * (rockNoise(vec3(p.xz * 7.0, 4.0)) - 0.5)
                 + 0.016 * (rockNoise(vec3(p.xz * 26.0, 2.0)) - 0.5);
      float strata = (p.y + tilt + 0.022 * rockNoise(p * vec3(9.0, 13.0, 9.0))) * 43.0;
      float bed = floor(strata);
      float bedTone = mix(rockHash(vec3(bed, 3.0, 1.0)),
                          rockNoise(vec3(p.xz * 6.0, bed * 1.6)), 0.62);
      float continuity = smoothstep(0.22, 0.62, rockNoise(vec3(p.xz * 12.0, bed)));
      float seams = mix(1.0, smoothstep(0.025, 0.15 + 0.18 * bedTone, fract(strata)), continuity);
      float weathering = rockNoise(p * vec3(37.0, 19.0, 37.0));
      float fracture = rockNoise(p * vec3(125.0, 33.0, 125.0));
      float grain = rockNoise(p * 284.0);
      float ash = smoothstep(0.27, 0.85, bedTone * 0.72 + weathering * 0.42);
      vec3 rock = mix(vec3(0.20, 0.185, 0.16), vec3(0.30, 0.28, 0.24), ash);
      rock *= (0.83 + 0.17 * seams) * (0.84 + 0.20 * fracture + 0.12 * grain);
      float inclusions = rockNoise(p * vec3(56.0, 79.0, 56.0));
      rock *= 1.0 - 0.16 * smoothstep(0.69, 0.86, inclusions);
      diffuseColor.rgb *= rock;
    `).replace("#include <opaque_fragment>", `
      outgoingLight = mix(diffuseColor.rgb * 0.75, outgoingLight, 0.35);
      #include <opaque_fragment>
    `);
  };
  return material;
}

const walls = new THREE.BufferGeometry();
const wallPositions = new Float32Array(edges.length / 2 * 18);
walls.setAttribute("position", new THREE.BufferAttribute(wallPositions, 3));
const sidewall = new THREE.Mesh(walls, makeRockMaterial());
sidewall.receiveShadow = true;
sidewall.castShadow = true;
scene.add(sidewall);
// Annotation geometry shares the main terrain depth buffer. Only the exterior
// name text is drawn on the 2D canvas, so leaders/pins cannot X-ray a mountain.
const annotationScene=new THREE.Scene();
const leaderPositions=new Float32Array(visibleMarkers.length*24);
const leaderGeometry=new THREE.BufferGeometry();
leaderGeometry.setAttribute("position",new THREE.BufferAttribute(leaderPositions,3));
const leaderMesh=new THREE.LineSegments(leaderGeometry,new THREE.LineBasicMaterial({
  color:0x5c7266,transparent:true,opacity:0.72,depthTest:true,depthWrite:false,toneMapped:false
}));
leaderMesh.frustumCulled=false;
annotationScene.add(leaderMesh);
const pinPositions=new Float32Array(visibleMarkers.length*3);
const pinGeometry=new THREE.BufferGeometry();
pinGeometry.setAttribute("position",new THREE.BufferAttribute(pinPositions,3));
const pinMaterial=new THREE.PointsMaterial({color:markerColor,size:7,sizeAttenuation:false,
  depthTest:true,depthWrite:false,toneMapped:false});
pinMaterial.onBeforeCompile=shader=>{
  shader.fragmentShader=shader.fragmentShader.replace("#include <color_fragment>",`
    #include <color_fragment>
    float pinRadius=length(gl_PointCoord-0.5);
    if(pinRadius>0.5)discard;
    diffuseColor.rgb=mix(vec3(0.035,0.065,0.045),diffuseColor.rgb,1.0-smoothstep(0.34,0.43,pinRadius));
  `);
};
const pinMesh=new THREE.Points(pinGeometry,pinMaterial);
pinMesh.frustumCulled=false;
annotationScene.add(pinMesh);
let pinSourceCache;
let baseY = -0.045;
// Average adjoining perimeter normals to remove the artificial vertical striping
// caused by rendering every boundary segment as a separately lit flat panel.
const boundaryNormals = new Float32Array(vertexCount * 3);
for (let i=0;i<edges.length;i+=2) {
  const a=edges[i]*3,b=edges[i+1]*3;
  const dx=sourcePositions[b]-sourcePositions[a],dz=sourcePositions[b+2]-sourcePositions[a+2];
  const length=Math.hypot(dx,dz);
  if(!length)continue;
  for(const v of [a,b]) {boundaryNormals[v]-=dz/length;boundaryNormals[v+2]+=dx/length;}
}
const wallNormals = new Float32Array(wallPositions.length);
for(let i=0;i<edges.length;i+=2) {
  const a=edges[i]*3,b=edges[i+1]*3;
  for(const [corner,v] of [a,a,b,b,a,b].entries()) {
    const length=Math.hypot(boundaryNormals[v],boundaryNormals[v+2]);
    wallNormals.set([boundaryNormals[v]/length,0,boundaryNormals[v+2]/length],i*9+corner*3);
  }
}
walls.setAttribute("normal",new THREE.BufferAttribute(wallNormals,3));
function updateHeight() {
  const scale = Number(byId("scale").value);
  const origin=sourceMinY*scale,delta=origin-viewOriginY;
  camera.position.y+=delta;control.target.y+=delta;viewOriginY=origin;
  const baseDepth=Math.min(0.008,Math.max(0.0015,(sourceMaxY-sourceMinY)*scale*0.18));
  baseY=origin-baseDepth;backdrop.position.y=baseY-0.006;
  reliefScale.value = scale;
  byId("ratio").value = scale + "×";
  for (let i = 1; i < positions.length; i += 3) positions[i] = sourcePositions[i] * scale;
  for (let i = 0; i < edges.length; i += 2) {
    const a = edges[i] * 3;
    const b = edges[i + 1] * 3;
    const [ax, ay, az] = positions.subarray(a, a + 3);
    const [bx, by, bz] = positions.subarray(b, b + 3);
    wallPositions.set([ax,ay,az, ax,baseY,az, bx,by,bz, bx,by,bz, ax,baseY,az, bx,baseY,bz], i * 9);
  }
  for (const geometry of [top,walls]) {
    geometry.attributes.position.needsUpdate = true;
    geometry.computeBoundingSphere();
  }
  top.computeVertexNormals();
  top.computeBoundingBox();
  applyLighting(false);
  render();
}

function setAspect(aspect, exportFrame = false) {
  const previewHalf = host.clientWidth < 560 ? 0.90 : 0.52;
  const exportHalf = aspect > 1.6 ? 0.60 : 0.74;
  const half = visibleMarkers.length ? (exportFrame ? exportHalf : previewHalf) : 0.68;
  camera.left = -half * Math.max(1, aspect);
  camera.right = -camera.left;
  camera.top = half * Math.max(1, 1 / aspect);
  camera.bottom = -camera.top;
  camera.updateProjectionMatrix();
}

function render() {
  renderer.render(scene, camera);
  const size=renderer.getDrawingBufferSize(new THREE.Vector2());
  themes?.prepare(size.x,size.y);
  const ctx = labels.getContext("2d");
  ctx.clearRect(0, 0, labels.width, labels.height);
  drawDistrictLabels(ctx, size.x, size.y);
  renderAnnotations();
  drawMapFurniture(ctx, size.x, size.y);
  themes?.draw(ctx, size.x, size.y);
  viewportControls?.sync();
}

function resize() {
  if(!host.clientWidth||!host.clientHeight)return;
  renderer.setSize(host.clientWidth, host.clientHeight, false);
  labels.width = renderer.domElement.width;
  labels.height = renderer.domElement.height;
  setAspect(host.clientWidth / host.clientHeight);
  render();
}
function restore() {
  camera.position.set(0.33, viewOriginY+1.18, 1.65);
  camera.zoom = visibleMarkers.length ? 1.04 : 1.12;
  control.target.set(0, viewOriginY+0.025, 0);
  camera.updateProjectionMatrix();
  control.update();
  render();
}

function mapFactor(width, height) {
  return Math.max(0.7, Math.min(width, height) / 1000);
}

function isPlanView() {
  return control.getPolarAngle() < 0.001;
}

function drawMapFurniture(ctx, width, height) {
  const factor = mapFactor(width, height);
  const origin = new THREE.Vector3().project(camera);
  const north = new THREE.Vector3(0, 0, -1).project(camera);
  const angle = Math.atan2((north.x - origin.x) * width, (north.y - origin.y) * height);
  ctx.save();
  ctx.translate(52 * factor, 59 * factor);
  ctx.scale(factor, factor);
  ctx.strokeStyle = "#a4b7b2";
  ctx.fillStyle = panelColor;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(0, 0, 27, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  for (let i = 0; i < 4; i++) {
    ctx.rotate(Math.PI / 2);
    ctx.beginPath();
    ctx.moveTo(0, -26);
    ctx.lineTo(0, -21);
    ctx.stroke();
  }
  ctx.rotate(angle);
  ctx.fillStyle = ink;
  ctx.beginPath();
  ctx.moveTo(0, -18);
  ctx.lineTo(7, 0);
  ctx.lineTo(0, 4);
  ctx.lineTo(-7, 0);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#8ba7a2";
  ctx.beginPath();
  ctx.moveTo(0, 18);
  ctx.lineTo(7, 0);
  ctx.lineTo(0, 4);
  ctx.lineTo(-7, 0);
  ctx.closePath();
  ctx.fill();
  ctx.rotate(-angle);
  ctx.font = "600 15px Microsoft YaHei, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = ink;
  ctx.fillText("北", 33 * Math.sin(angle), -33 * Math.cos(angle));
  ctx.restore();

  ctx.save();
  ctx.fillStyle=panelColor;
  ctx.font=`500 ${12*factor}px Microsoft YaHei,sans-serif`;
  ctx.textAlign="right";
  const scale=Number(byId("scale").value);
  const text=scale===1 ? "真实 DEM · 垂直 1×" : `真实 DEM · 垂直增强 ${scale}×`;
  const badgeWidth=ctx.measureText(text).width+22*factor;
  ctx.fillRect(width-badgeWidth-18*factor,18*factor,badgeWidth,29*factor);
  ctx.fillStyle=ink;
  ctx.fillText(text,width-29*factor,37*factor);
  ctx.restore();

  elevationDisplay.drawLegend(ctx,width,height,factor,{ink,panelColor});
  if (!isPlanView()) return;
  const metresPerPixel = groundMetresPerUnit * (camera.right - camera.left) / (camera.zoom * width);
  const target = width * 0.19 * metresPerPixel;
  const order = 10 ** Math.floor(Math.log10(target));
  const metres = (target >= 5 * order ? 5 : target >= 2 * order ? 2 : 1) * order;
  const x = 28 * factor;
  const y = height - 32 * factor;
  const length = metres / metresPerPixel;
  ctx.save();
  ctx.fillStyle = panelColor;
  ctx.fillRect(x-8*factor, y-45*factor, Math.max(length, 100*factor)+16*factor, 53*factor);
  ctx.font = `${13 * factor}px Microsoft YaHei, sans-serif`;
  ctx.fillStyle = ink;
  ctx.textBaseline = "bottom";
  ctx.fillText("中心纬度参考", x, y-23*factor);
  ctx.fillText("0", x, y-7*factor);
  ctx.textAlign = "right";
  ctx.fillText(metres >= 1000 ? metres/1000 + " km" : metres + " m", x+length, y-7*factor);
  ctx.fillRect(x, y-5*factor, length/2, 5*factor);
  ctx.strokeStyle = ink;
  ctx.lineWidth = factor;
  ctx.strokeRect(x, y-5*factor, length, 5*factor);
  ctx.restore();
}

function projectedWallBounds(width, height) {
  const m = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).elements;
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  // Interior peaks can extend above the perimeter when relief is enhanced.
  for (let offset = 0; offset < positions.length; offset+=3) {
    const x = positions[offset];
    const z = positions[offset+2];
    const nx = m[0]*x + m[8]*z + m[12];
    const ny = m[1]*x + m[9]*z + m[13];
    const yt = positions[offset+1];
    const xt = (nx + m[4]*yt + 1)*width/2;
    const xb = (nx + m[4]*baseY + 1)*width/2;
    const st = (1 - ny - m[5]*yt)*height/2;
    const sb = (1 - ny - m[5]*baseY)*height/2;
    left = Math.min(left,xt,xb);
    right = Math.max(right,xt,xb);
    top = Math.min(top,st,sb);
    bottom = Math.max(bottom,st,sb);
  }
  return {left,right,top,bottom};
}

function perimeterLabelSlots(count, width, height, factor, nameWidth) {
  const extent = Math.min(width, height);
  const bounds = projectedWallBounds(width,height);
  const margin = Math.max(24*factor,0.032*extent);
  const inset = 18*factor;
  const left = Math.max(inset, bounds.left-margin-nameWidth);
  const right = Math.min(width-inset, bounds.right+margin+nameWidth);
  const top = Math.max(74*factor, bounds.top-margin);
  const bottom = Math.min(height-62*factor,bounds.bottom+margin);
  const cx = (left+right)/2;
  const cy = (top+bottom)/2;
  const spanX = Math.min((right-left)*0.38,extent*0.33);
  const spanY = (bottom-top)*0.36;
  const rails = [
    {x: cx, y: top, dx: spanX, dy: 0, align:"center", nx:0, ny:1},
    {x: right, y: cy, dx: 0, dy: spanY, align:"right", nx:-1, ny:0},
    {x: cx, y: bottom, dx: -spanX, dy: 0, align:"center", nx:0, ny:-1},
    {x: left, y: cy, dx: 0, dy: -spanY, align:"left", nx:1, ny:0}
  ];
  if (count === 1) return rails;
  const counts = Array(4).fill(Math.floor(count / 4));
  for (const side of [0,2,1,3].slice(0,count % 4)) counts[side]++;
  return rails.flatMap((rail,index) => Array.from({length:counts[index]}, (_,i) => {
    const t = (2*i + 1) / counts[index] - 1;
    return {...rail, x:rail.x+t*rail.dx, y:rail.y+t*rail.dy};
  }));
}

function drawDistrictLabels(ctx, width, height) {
  if (!visibleMarkers.length) return;
  const factor = mapFactor(width, height);
  const dot = 3.3 * factor;
  const heightScale = Number(byId("scale").value);
  pinSourceCache??=visibleMarkers.map(({position:[x,y,z]})=>sampleMeshXZ(x,z)??[x,y,z]);
  const anchors = visibleMarkers.map(({name},index) => {
    const [x,y,z]=pinSourceCache[index];
    const world=new THREE.Vector3(x,y*heightScale+0.00025,z);
    const point = world.clone().project(camera);
    return {name,world,depth:point.z,x:(point.x+1)*width/2,y:(1-point.y)*height/2};
  });
  const angle = p => Math.atan2(p.y-height/2, p.x-width/2);
  anchors.sort((a,b) => angle(a)-angle(b));
  const maxName = Math.max(...anchors.map(p => Array.from(p.name).length));
  const font = Math.min(18*factor, Math.min(width,height)*0.46 / (Math.ceil(anchors.length/4)*maxName));
  ctx.save();
  ctx.font = `600 ${font}px "Microsoft YaHei", sans-serif`;
  const nameWidth = Math.max(...anchors.map(p => ctx.measureText(p.name).width));
  const slots = perimeterLabelSlots(anchors.length,width,height,factor,nameWidth)
    .sort((a,b) => angle(a)-angle(b));
  let offset = 0;
  let bestCost = Infinity;
  for (let i = 0; i < slots.length; i++) {
    const cost = anchors.reduce((total,p,j) => {
      const slot = slots[(i+j)%slots.length];
      return total + (p.x-slot.x)**2 + (p.y-slot.y)**2;
    },0);
    if (cost < bestCost) {
      offset = i;
      bestCost = cost;
    }
  }
  ctx.textBaseline = "middle";
  let leaderOffset=0,pinOffset=0;
  const unproject=(x,y,depth)=>new THREE.Vector3(x/width*2-1,1-y/height*2,depth).unproject(camera);
  const segment=(a,b)=>{leaderPositions.set(a.toArray(),leaderOffset);leaderPositions.set(b.toArray(),leaderOffset+3);leaderOffset+=6;};
  for (const [i,p] of anchors.entries()) {
    const slot = slots[(i+offset)%slots.length];
    const labelExtent = slot.nx ? ctx.measureText(p.name).width : font/2;
    const startX = slot.x + slot.nx * (labelExtent + 7*factor);
    const startY = slot.y + slot.ny * (labelExtent + 7*factor);
    const elbowX = startX + slot.nx * 12*factor;
    const elbowY = startY + slot.ny * 12*factor;
    const start=unproject(startX,startY,p.depth),elbow=unproject(elbowX,elbowY,p.depth);
    segment(start,elbow);segment(elbow,p.world);
    const bearing = Math.atan2(p.y-elbowY,p.x-elbowX);
    segment(p.world,unproject(p.x-8*factor*Math.cos(bearing-0.39),p.y-8*factor*Math.sin(bearing-0.39),p.depth));
    segment(p.world,unproject(p.x-8*factor*Math.cos(bearing+0.39),p.y-8*factor*Math.sin(bearing+0.39),p.depth));
    pinPositions.set(p.world.toArray(),pinOffset);pinOffset+=3;
    ctx.textAlign = slot.align;
    ctx.fillStyle=ink;
    ctx.fillText(p.name,slot.x,slot.y);
  }
  leaderGeometry.attributes.position.needsUpdate=true;
  pinGeometry.attributes.position.needsUpdate=true;
  pinMaterial.size=dot*2.3/renderer.getPixelRatio();
  ctx.restore();
}

function renderAnnotations() {
  const autoClear=renderer.autoClear;
  renderer.autoClear=false;
  try {renderer.render(annotationScene,camera);}finally {renderer.autoClear=autoClear;}
}

function paintBackground(ctx, size) {
  const gradient = ctx.createRadialGradient(size * 0.32, size * 0.13, size * 0.05, size * 0.5, size * 0.5, size * 0.74);
  const colors=styleState.style==="cinematic"?["#294653","#142b37","#07151f"]:["#f2f4ee","#e4eae1","#d6e0d6"];
  gradient.addColorStop(0, colors[0]);
  gradient.addColorStop(0.62, colors[1]);
  gradient.addColorStop(1, colors[2]);
  ctx.fillStyle = gradient;
  ctx.fillRect(0,0,size,size);
}

function buildUrbanInset() {
  if (districtData.markers.length < 12) return null;
  const positions = districtData.markers.map(marker => marker.position);
  const nearby = positions.map(origin => positions
    .map(point => ({point, distance: Math.hypot(point[0]-origin[0], point[2]-origin[2])}))
    .sort((a,b) => a.distance - b.distance).slice(0,5))
    .sort((a,b) => a[4].distance - b[4].distance)[0];
  const xs = nearby.map(({point}) => point[0]);
  const zs = nearby.map(({point}) => point[2]);
  const x = (Math.min(...xs) + Math.max(...xs)) / 2;
  const z = (Math.min(...zs) + Math.max(...zs)) / 2;
  const canvas = document.createElement("canvas");
  canvas.width = 720;
  canvas.height = 460;
  const aspect = canvas.width / canvas.height;
  const half = 0.75 * Math.max(Math.max(...xs)-Math.min(...xs), (Math.max(...zs)-Math.min(...zs))*aspect, 0.16);
  const insetCamera = new THREE.OrthographicCamera(-half,half,half/aspect,-half/aspect,0.01,6);
  insetCamera.up.set(0,0,-1);
  insetCamera.position.set(x,2,z);
  insetCamera.lookAt(x,0,z);
  renderer.setSize(canvas.width,canvas.height,false);
  renderer.render(scene,insetCamera);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = footerColor;
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(renderer.domElement,0,0);
  return canvas;
}

function drawMapFooter(ctx, width, top, height, planView, inset) {
  ctx.save();
  ctx.fillStyle = footerColor;
  ctx.fillRect(0, top, width, height);
  ctx.fillStyle = "#42636a";
  ctx.fillRect(0, top, width, 1);
  ctx.fillStyle = ink;
  if(height<242) {
    ctx.font="600 27px Microsoft YaHei,sans-serif";
    ctx.fillText(cityTitle,32,top+35);
    ctx.font="18px Microsoft YaHei,sans-serif";
    ctx.fillText((planView?"正北俯视":"立体图")+" · "+heightDescription()+" · "+surfaceDescription()+" · 侧壁示意",32,top+65,width-64);
    ctx.font="15px Microsoft YaHei,sans-serif";
    ctx.fillStyle=mutedInk;
    ctx.fillText(`EPSG:3857 · 地形：${city.dem} · 区界：${boundaryCredit}`,32,top+93,width-64);
    ctx.fillText(imageryCredit,32,top+119,width-64);
    ctx.restore();
    return;
  }
  ctx.font = "600 40px Microsoft YaHei, sans-serif";
  ctx.fillText(cityTitle, 42, top + 58);
  ctx.fillStyle = mutedInk;
  ctx.font = "24px Microsoft YaHei, sans-serif";
  ctx.fillText((planView ? "正北俯视" : "斜俯视立体图") + "  ·  " + subtitle + "  ·  " + heightDescription() + " · "+surfaceDescription() + (planView ? "" : "  ·  侧壁示意"), 42, top + 96,width-84);

  ctx.font = "24px Microsoft YaHei, sans-serif";
  ctx.textBaseline = "middle";
  let x = 42;
  const y = top + 134;
  const symbols = [["行政外界", cityColor, "line"]];
  if (city.districts.length) symbols.push(["下辖区划界线", districtColor, "line"]);
  if (visibleMarkers.length) symbols.push(["区内标注点", markerColor, "dot"], ["区名引线", "#5c7266", "arrow"]);
  for (const [name, color, type] of symbols) {
    ctx.fillStyle = color;
    if (type === "dot") {
      ctx.beginPath();
      ctx.arc(x + 18, y, 6, 0, Math.PI * 2);
      ctx.fill();
    } else if (type === "arrow") {
      ctx.fillRect(x,y-1,35,2);
      ctx.beginPath();
      ctx.moveTo(x+36,y);
      ctx.lineTo(x+28,y-5);
      ctx.lineTo(x+28,y+5);
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.fillRect(x, y - 2, 36, 4);
    }
    ctx.fillStyle = ink;
    ctx.fillText(name, x + 49, y);
    x += 220;
  }
  ctx.textBaseline = "alphabetic";
  ctx.font = "21px Microsoft YaHei, sans-serif";
  ctx.fillStyle = mutedInk;
  ctx.fillText(`EPSG:3857 · 地形：${city.dem} · 区界：${boundaryCredit} · 名录：${city.catalogue}`, 42, top + height - 57, width - 84);
  ctx.fillText(imageryCredit, 42, top + height - 22, width - 84);
  if (inset) {
    const insetX = width - 402;
    ctx.fillText("城区局部放大 · 正北", insetX, top + 31);
    ctx.drawImage(inset,insetX,top + 44,360,230);
    ctx.strokeStyle = "#78908e";
    ctx.strokeRect(insetX,top + 44,360,230);
  }
  ctx.restore();
}

async function exportMap({size="portrait",format="png",framing="preview"} = {}) {
  if(!sizes[size]||!["png","pdf"].includes(format)||!["preview","city"].includes(framing))throw new Error("无效的导出设置");
  const [width,height]=sizes[size];
  const wide=size==="wide";
  const footerHeight = (wide?142:districtData.markers.length >= 12 ? 356 : 242)*width/1800;
  const mapHeight=height-footerHeight;
  const planView = isPlanView();
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  const ratio = renderer.getPixelRatio();
  const aspect=host.clientWidth/host.clientHeight;
  const frameWidth=framing==="preview"?Math.round(Math.min(width,mapHeight*aspect)):width;
  const frameHeight=framing==="preview"?Math.round(frameWidth/aspect):mapHeight;
  const frame=document.createElement("canvas");frame.width=frameWidth;frame.height=frameHeight;
  const frameCtx=frame.getContext("2d");
  renderer.setPixelRatio(1);
  renderer.setSize(frameWidth,frameHeight,false);
  setAspect(framing==="preview"?aspect:width/mapHeight,framing!=="preview");
  let inset;
  try {
    render();
    paintBackground(frameCtx,Math.max(frameWidth,frameHeight));
    frameCtx.drawImage(renderer.domElement,0,0);
    drawDistrictLabels(frameCtx,frameWidth,frameHeight);
    drawMapFurniture(frameCtx,frameWidth,frameHeight);
    themes?.draw(frameCtx,frameWidth,frameHeight);
    paintBackground(ctx, Math.max(width,mapHeight));
    ctx.drawImage(frame,(width-frameWidth)/2,(mapHeight-frameHeight)/2);
    if(!wide)inset = buildUrbanInset();
  } finally {
    renderer.setPixelRatio(ratio);
    resize();
  }
  ctx.save();
  ctx.translate(0,mapHeight);
  ctx.scale(width/1800,width/1800);
  drawMapFooter(ctx,1800,0,footerHeight*1800/width,planView,inset);
  ctx.restore();
  return encodeMap(canvas,format);
}
byId("save").onclick = async () => {
  const format=byId("export-format").value,size=byId("export-size").value;
  byId("save").disabled=true;
  try {
    const blob=await exportMap({size,format,framing:byId("export-framing").value});
    saveBlob(blob,city.name+"-"+(isPlanView()?"正北":"立体")+"专题图."+format);
    byId("export-status").textContent="已导出 "+sizes[size].join(" × ")+" "+format.toUpperCase()+"。";
  }catch(error){byId("export-status").textContent="导出失败。"+error.message;}
  finally{byId("save").disabled=false;}
};

function heightDescription() {
  const scale=Number(byId("scale").value);
  return scale===1 ? "真实垂直比例 1×" : `垂直增强 ${scale}×（非等比例）`;
}
function surfaceDescription(){return {imagery:"原始影像",elevation:"DEM海拔设色",blend:"影像叠加DEM海拔色"}[styleState.surface];}
function getStyleState(){return {...styleState};}
function applyLighting(rebuild=true) {
  const movie=styleState.style==="cinematic",strength=styleState.lightStrength/100;
  document.body.dataset.renderStyle=styleState.style;
  cityColor=movie?"#bfd2b6":"#547f70";districtColor=movie?"#dec68a":"#ffe6a1";
  ink=movie?"#eee5c9":"#253e35";mutedInk=movie?"#b5c7bf":"#52675b";
  panelColor=movie?"rgba(15,34,44,.9)":"rgba(246,248,240,.94)";
  footerColor=movie?"#10232d":"#eef2e9";
  sky.color.set(movie?0xc5ddeb:0xf1f5eb);sky.groundColor.set(movie?0x4b4d3b:0x9b967d);
  sky.intensity=movie?1.05:1.8;
  sun.color.set(movie?0xffdb9c:0xfff4df);sun.intensity=(movie?3.8:2.4)*strength;
  const angle=styleState.lightAngle*toRad;
  sun.position.set(Math.sin(angle)*1.7,viewOriginY+1.6,Math.cos(angle)*1.7);
  fill.color.set(movie?0xb7d5ed:0xd6e6ef);fill.intensity=movie?0.95:0.65;
  fill.position.set(1.1,viewOriginY+0.6,0.9);
  rim.intensity=movie?1.2:0.1;rim.position.set(.8,viewOriginY+1.4,-1.1);
  for(const light of [sun,fill,rim])light.target.position.set(0,viewOriginY,0);
  renderer.toneMappingExposure=movie?1.1:1.25;
  scene.fog=movie?new THREE.Fog(0x142b37,3.2,6):null;
  backdrop.material.color.set(movie?0x00050a:0x405849);backdrop.material.opacity=movie?0.36:0.22;
  leaderMesh.material.color.set(movie?0xddd7ba:0x5c7266);
  if(rebuild&&activeBoundaryStyle!==styleState.style){
    districtLines.material.map?.dispose();districtLines.material.map=districtTexture();
    districtLines.material.needsUpdate=true;activeBoundaryStyle=styleState.style;
  }
  byId("render-style").value=styleState.style;
  byId("light-angle").value=styleState.lightAngle;byId("light-angle-value").value=styleState.lightAngle+"°";
  byId("light-strength").value=styleState.lightStrength;byId("light-strength-value").value=styleState.lightStrength+"%";
  byId("surface-mode").value=styleState.surface;elevationDisplay.setMode(styleState.surface);
  updatePrompt(isPlanView()?"north":"relief",Number(byId("scale").value),styleState);
}
byId("render-style").onchange=()=>{styleState.style=byId("render-style").value;applyLighting();render();};
byId("light-angle").oninput=()=>{styleState.lightAngle=Number(byId("light-angle").value);applyLighting(false);render();};
byId("light-strength").oninput=()=>{styleState.lightStrength=Number(byId("light-strength").value);applyLighting(false);render();};
byId("surface-mode").onchange=()=>{styleState.surface=byId("surface-mode").value;applyLighting(false);render();};
function getCameraState() {
  const offset=camera.position.clone().sub(control.target);
  return {yaw:Math.atan2(offset.x,offset.z)*180/Math.PI,
    pitch:Math.atan2(offset.y,Math.hypot(offset.x,offset.z))*180/Math.PI,zoom:camera.zoom};
}
function setCameraState(next={}) {
  const current=getCameraState(),clamp=THREE.MathUtils.clamp;
  const yaw=Number.isFinite(next.yaw)?clamp(next.yaw,-180,180):current.yaw;
  const pitch=Number.isFinite(next.pitch)?clamp(next.pitch,5,90):current.pitch;
  const zoom=Number.isFinite(next.zoom)?clamp(next.zoom,control.minZoom,control.maxZoom):current.zoom;
  const radius=camera.position.distanceTo(control.target)||2;
  const spherical=new THREE.Spherical(radius,Math.max(0.000001,(90-pitch)*toRad),yaw*toRad);
  camera.position.copy(control.target).add(new THREE.Vector3().setFromSpherical(spherical));
  camera.zoom=zoom;camera.updateProjectionMatrix();control.update();render();updateViewControls();
}
function getAnnotationState() {
  const cast=new THREE.Raycaster(),direction=camera.getWorldDirection(new THREE.Vector3());
  const bufferSize=renderer.getDrawingBufferSize(new THREE.Vector2()),gl=renderer.getContext();
  return visibleMarkers.map(({name},i)=>{
    const [x,y,z]=pinSourceCache[i],point=new THREE.Vector3(x,y*Number(byId("scale").value)+0.00025,z);
    const origin=point.clone().addScaledVector(direction,-6);
    cast.set(origin,direction);cast.far=6-0.00015;
    const projected=point.clone().project(camera),pixel=new Uint8Array(4);
    const px=Math.floor((projected.x+1)*bufferSize.x/2),py=Math.floor((projected.y+1)*bufferSize.y/2);
    const inFrame=px>=0&&px<bufferSize.x&&py>=0&&py<bufferSize.y;
    let colorError=Infinity;
    if(inFrame)for(let dx=-2;dx<=2;dx++)for(let dy=-2;dy<=2;dy++) {
      const sample=new Uint8Array(4);
      gl.readPixels(THREE.MathUtils.clamp(px+dx,0,bufferSize.x-1),THREE.MathUtils.clamp(py+dy,0,bufferSize.y-1),1,1,gl.RGBA,gl.UNSIGNED_BYTE,sample);
      const error=Math.max(Math.abs(sample[0]-255),Math.abs(sample[1]-242),Math.abs(sample[2]-191));
      if(error<colorError){colorError=error;pixel.set(sample);}
    }
    return {name,occluded:cast.intersectObjects([surface,sidewall],false).length>0,
      inFrame,pixel:[...pixel],screen:[px,bufferSize.y-py],gpuPinVisible:inFrame&&colorError<6};
  });
}
function getReliefState() {
  const scale=Number(byId("scale").value);
  const renderedRange=top.boundingBox.max.y-top.boundingBox.min.y;
  return {
    mode:byId("terrain-mode").value,heightScale:scale,recommendedScale,
    elevationMetres:metadata.dem.sampledRange,
    horizontalSpanMetres:groundMetresPerUnit,
    verticalSpanMetres:(sourceMaxY-sourceMinY)*groundMetresPerUnit,
    localHorizontalVerticalRatio:scale,
    sourceRange:sourceMaxY-sourceMinY,renderedRange,
    // Compare the actual surface vertex range, excluding the decorative base.
    projectedReliefPixels:renderedRange*Math.abs(camera.matrixWorldInverse.elements[5])
      *camera.zoom*host.clientHeight/(camera.top-camera.bottom),
    cameraElevationDegrees:Math.atan2(camera.position.y-control.target.y,
      Math.hypot(camera.position.x-control.target.x,camera.position.z-control.target.z))*180/Math.PI
  };
}
function updateViewControls() {
  const north = isPlanView();
  byId("north-view").setAttribute("aria-pressed",String(north));
  byId("restore").setAttribute("aria-pressed",String(!north));
  if (byId("city").value === city.code) byId("view-mode").value = north ? "north" : "relief";
  const mode=byId("terrain-mode").value,scale=Number(byId("scale").value);
  byId("enhanced-relief").setAttribute("aria-pressed",String(mode==="enhanced"));
  byId("actual-relief").setAttribute("aria-pressed",String(scale===1));
  byId("terrain-readout").textContent=heightDescription()+` · 水平跨度约 ${(groundMetresPerUnit/1000).toFixed(1)} km · 地表高差 ${Math.round((sourceMaxY-sourceMinY)*groundMetresPerUnit)} m`;
  byId("terrain-readout").title=`原始DEM海拔 ${Math.round(metadata.dem.sampledRange[0])}–${Math.round(metadata.dem.sampledRange[1])} m；1×垂直/水平等比按中心纬度换算，受地图投影变形影响。`;
  updatePrompt(north ? "north" : "relief",Number(byId("scale").value));
}
byId("scale").oninput = () => {
  byId("terrain-mode").value=Number(byId("scale").value)===1?"actual":"custom";
  updateHeight();
  updateViewControls();
};
byId("enhanced-relief").onclick=()=>{
  byId("terrain-mode").value="enhanced";
  byId("scale").value=recommendedScale;
  updateHeight();restore();updateViewControls();
};
byId("actual-relief").onclick=()=>{
  byId("terrain-mode").value="actual";
  byId("scale").value=1;
  updateHeight();updateViewControls();
};
byId("inspect-relief").onclick=()=>{
  byId("terrain-mode").value="actual";byId("scale").value=1;
  updateHeight();setCameraState({pitch:25,zoom:2.8});updateViewControls();
  byId("relief-status").textContent="近看真实地形：只放大视角，高度保持1×；点击全图或立体恢复全域。";
};
byId("restore").onclick = () => { restore(); updateViewControls(); };
function showNorth() {
  control.target.set(0,viewOriginY,0);
  camera.position.set(0,viewOriginY+2,0.00001);
  camera.zoom = visibleMarkers.length ? 1.05 : 1.13;
  camera.updateProjectionMatrix();
  control.update();
  render();
}
byId("north-view").onclick = () => { showNorth(); updateViewControls(); };
control.addEventListener("change", render);
control.addEventListener("end",updateViewControls);
new ResizeObserver(resize).observe(host);
let triangleBuckets;
function sampleSurface(lon,lat) {
  const x=(lon*toRad-(west+east)*toRad/2)/mapSpan;
  const z=((southY+northY)/2-mercatorY(lat))/mapSpan;
  return sampleMeshXZ(x,z);
}
function sampleMeshXZ(x,z) {
  const cell = value=>Math.floor((value+0.5)*64);
  if(!triangleBuckets){
    triangleBuckets=new Map();
    for(let i=0;i<indices.length;i+=3){
      const vertices=[indices[i]*3,indices[i+1]*3,indices[i+2]*3];
      const xs=vertices.map(v=>sourcePositions[v]),zs=vertices.map(v=>sourcePositions[v+2]);
      for(let ix=cell(Math.min(...xs));ix<=cell(Math.max(...xs));ix++){
        for(let iz=cell(Math.min(...zs));iz<=cell(Math.max(...zs));iz++){
          const key=ix+","+iz;
          if(!triangleBuckets.has(key))triangleBuckets.set(key,[]);
          triangleBuckets.get(key).push(i);
        }
      }
    }
  }
  for(const i of triangleBuckets.get(cell(x)+","+cell(z))??[]){
    const a=indices[i]*3,b=indices[i+1]*3,c=indices[i+2]*3;
    const ax=sourcePositions[a],az=sourcePositions[a+2],bx=sourcePositions[b],bz=sourcePositions[b+2],cx=sourcePositions[c],cz=sourcePositions[c+2];
    const d=(bz-cz)*(ax-cx)+(cx-bx)*(az-cz);
    if(Math.abs(d)<1e-14)continue;
    const u=((bz-cz)*(x-cx)+(cx-bx)*(z-cz))/d;
    const v=((cz-az)*(x-cx)+(ax-cx)*(z-cz))/d;
    if(u>=-1e-6&&v>=-1e-6&&u+v<=1.000001){
      return [x,u*sourcePositions[a+1]+v*sourcePositions[b+1]+(1-u-v)*sourcePositions[c+1],z];
    }
  }
  return null;
}

const probeButton = byId("probe-elevation");
const probeOutput = byId("elevation-query");
const probeRay = new THREE.Raycaster();
let probePointer;
probeButton.onclick = () => {
  const active = probeButton.getAttribute("aria-pressed") !== "true";
  probeButton.setAttribute("aria-pressed", String(active));
  host.classList.toggle("query-elevation", active);
  probeOutput.hidden = !active;
  if (active) probeOutput.textContent = "点击地表查看原始海拔";
};
renderer.domElement.addEventListener("pointerdown", event => {
  if (event.isPrimary && event.button === 0) probePointer = [event.clientX, event.clientY];
});
renderer.domElement.addEventListener("pointercancel", () => { probePointer = undefined; });
renderer.domElement.addEventListener("pointerup", event => {
  if (!event.isPrimary) return;
  const start = probePointer;
  probePointer = undefined;
  if (probeOutput.hidden || !start || Math.hypot(event.clientX-start[0],event.clientY-start[1]) > 5) return;
  const bounds = renderer.domElement.getBoundingClientRect();
  const cursor = new THREE.Vector2(
    2 * (event.clientX - bounds.left) / bounds.width - 1,
    1 - 2 * (event.clientY - bounds.top) / bounds.height
  );
  probeRay.setFromCamera(cursor, camera);
  const hit = probeRay.intersectObjects([surface,sidewall], false)[0];
  if (hit?.object !== surface) {
    probeOutput.textContent = "此处没有可查询的地表";
    return;
  }
  const {x,z} = hit.point;
  const source = sampleMeshXZ(x,z);
  if (!source) return;
  const metres = Math.round(source[1] * groundMetresPerUnit);
  const longitude = (west+east)/2 + x*mapSpan/toRad;
  const latitude = Math.atan(Math.sinh((southY+northY)/2-z*mapSpan))/toRad;
  probeOutput.textContent = `约 ${metres.toLocaleString("zh-CN")} m · ${longitude.toFixed(3)}°E, ${latitude.toFixed(3)}°N`;
});
themes=installThemes({
  scene,top,modelUrl,metadata,city,sampleSurface,render,annotationScene,
  getHeightScale:()=>Number(byId("scale").value),getPixelRatio:()=>renderer.getPixelRatio()
});
window.terrainStudio={
  cityName:city.name,exportMap,getTheme:themes.getTheme,setTheme:themes.setTheme,getReliefState,
  getCameraState,setCameraState,getAnnotationState,getStyleState,getElevationState:elevationDisplay.getState,
  dispose:()=>{themes.dispose();control.dispose();leaderGeometry.dispose();pinGeometry.dispose();
    leaderMesh.material.dispose();pinMaterial.dispose();renderer.dispose();renderer.forceContextLoss();}
};
installBatch(window.terrainStudio);
applyLighting();
if (view === "north") showNorth();
else restore();
updateHeight();
resize();
updateViewControls();
viewportControls=installViewport({getCamera:getCameraState,setCamera:setCameraState});
const cameraParams=new URLSearchParams(location.search),initialCamera={};
for(const key of ["yaw","pitch","zoom"]) {
  const value=Number(cameraParams.get(key));
  if(cameraParams.has(key)&&Number.isFinite(value))initialCamera[key]=value;
}
if(Object.keys(initialCamera).length)setCameraState(initialCamera);
host.classList.add("is-ready");
function currentMapLink() {
  const link = new URL(location.href);
  link.search = "";
  link.searchParams.set("city",city.code);
  link.searchParams.set("apply","1");
  link.searchParams.set("view",isPlanView() ? "north" : "relief");
  link.searchParams.set("height",byId("scale").value);
  link.searchParams.set("terrain",byId("terrain-mode").value);
  const pose=getCameraState();
  for(const key of ["yaw","pitch","zoom"])link.searchParams.set(key,pose[key].toFixed(3));
  link.searchParams.set("style",styleState.style);
  link.searchParams.set("surface",styleState.surface);
  link.searchParams.set("light",String(styleState.lightAngle));
  link.searchParams.set("strength",String(styleState.lightStrength));
  for (const code of labelCodes) link.searchParams.append("district",code);
  return link;
}
byId("save-recipe").onclick = () => {
  const recipe = {
    schemaVersion:1, city:{code:city.code,name:city.name}, labels:[...labelCodes],
    heightScale:Number(byId("scale").value),
    terrainMode:byId("terrain-mode").value,renderStyle:getStyleState(),
    exportFraming:byId("export-framing").value,
    camera:{position:camera.position.toArray(),target:control.target.toArray(),zoom:camera.zoom},
    view:isPlanView() ? "north" : "relief", selectionUrl:currentMapLink().href,
    sources:metadata, prompt:byId("render-prompt").value,
    thematicLayer:themes.getTheme(),
    generatedAt:new Date().toISOString()
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(recipe,null,2)],{type:"application/json"}));
  const a = document.createElement("a");
  a.href = url;
  a.download = city.name + "-制图参数.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url),5000);
  byId("recipe-note").textContent = "已下载参数与数据指纹。";
};
byId("copy-map-link").onclick = async () => {
  const url = currentMapLink().href;
  try {
    await navigator.clipboard.writeText(url);
    byId("recipe-note").textContent = "已复制选区链接，包含城市、标注、视角类型和高程倍率。";
  } catch {
    byId("recipe-note").textContent = "请复制地址栏，或下载制图参数中的 selectionUrl。";
  }
};
byId("save-recipe").disabled = false;
byId("copy-map-link").disabled = false;
const fullscreen = byId("fullscreen");
const preview = byId("preview-shell");
if (document.fullscreenEnabled && preview.requestFullscreen) {
  fullscreen.hidden = false;
  fullscreen.onclick = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await preview.requestFullscreen();
    } catch {
      byId("relief-status").textContent = "当前浏览器窗口未允许全屏。";
    }
  };
  document.addEventListener("fullscreenchange", () => {
    const active = document.fullscreenElement === preview;
    fullscreen.setAttribute("aria-pressed",String(active));
    fullscreen.textContent = active ? "退出全屏" : "全屏";
  });
}
for (const id of ["scale", "north-view", "restore", "save", "enhanced-relief", "actual-relief", "inspect-relief", "probe-elevation"]) byId(id).disabled = false;
byId("relief-status").textContent = "拖动旋转，滚轮缩放。PNG 随当前视角导出。";
