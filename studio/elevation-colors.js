import * as THREE from "three";

// Fixed absolute elevations: the same metre value keeps the same colour across
// regions and across display exaggerations. Colours describe height, not snow,
// vegetation or geology.
export const elevationStops = [
  [-500,"#397b9c"],[0,"#43867b"],[200,"#83a66c"],[500,"#b5b678"],
  [1000,"#d3bd88"],[2000,"#b59369"],[3000,"#967b68"],[4500,"#b8ada0"],
  [6000,"#dedbd0"],[9000,"#f4f2e9"]
];
export function elevationColour(metres) {
  for(let i=1;i<elevationStops.length;i++) {
    const [low,a]=elevationStops[i-1],[high,b]=elevationStops[i];
    if(metres<=high)return new THREE.Color(a).lerp(new THREE.Color(b),THREE.MathUtils.clamp((metres-low)/(high-low),0,1));
  }
  return new THREE.Color(elevationStops.at(-1)[1]);
}
export function installElevationColours({geometry,material,sourcePositions,metresPerUnit,mode="blend"}) {
  const elevations=new Float32Array(sourcePositions.length/3);
  let minimum=Infinity,maximum=-Infinity;
  for(let i=0;i<elevations.length;i++){
    elevations[i]=sourcePositions[i*3+1]*metresPerUnit;
    minimum=Math.min(minimum,elevations[i]);maximum=Math.max(maximum,elevations[i]);
  }
  geometry.setAttribute("elevationMetres",new THREE.BufferAttribute(elevations,1));
  const colourMode={value:0};
  const previous=material.onBeforeCompile;
  const rgb=hex=>"vec3("+new THREE.Color(hex).toArray().map(v=>v.toFixed(7)).join(",")+")";
  let ramp="vec3 heightColour(float h){\n";
  for(let i=1;i<elevationStops.length;i++) {
    const [low,a]=elevationStops[i-1],[high,b]=elevationStops[i];
    ramp+=`if(h<=${high.toFixed(1)})return mix(${rgb(a)},${rgb(b)},clamp((h-(${low.toFixed(1)}))/${(high-low).toFixed(1)},0.0,1.0));\n`;
  }
  ramp+=`return ${rgb(elevationStops.at(-1)[1])};}\n`;
  material.onBeforeCompile=shader=>{
    previous.call(material,shader);
    shader.uniforms.elevationColourMode=colourMode;
    shader.vertexShader="attribute float elevationMetres;\nvarying float vElevationMetres;\n"+shader.vertexShader.replace("#include <begin_vertex>","#include <begin_vertex>\nvElevationMetres=elevationMetres;");
    shader.fragmentShader="uniform float elevationColourMode;\nvarying float vElevationMetres;\n"+ramp+shader.fragmentShader.replace("#include <map_fragment>",`
      #include <map_fragment>
      if(elevationColourMode>0.5){
        float coverage=elevationColourMode<1.5?1.0:0.60;
        diffuseColor.rgb=mix(diffuseColor.rgb,heightColour(vElevationMetres),coverage);
      }
    `);
  };
  material.customProgramCacheKey=()=>"terrain-elevation-colours-v1";
  let current;
  function setMode(value) {
    current=["imagery","elevation","blend"].includes(value)?value:"blend";
    colourMode.value={imagery:0,elevation:1,blend:2}[current];
  }
  setMode(mode);
  function drawLegend(ctx,width,height,factor,{ink,panelColor}) {
    if(current==="imagery")return;
    const min=Math.floor(minimum),max=Math.ceil(maximum);
    const x=width-266*factor,y=height-86*factor,w=244*factor;
    ctx.save();ctx.fillStyle=panelColor;ctx.fillRect(x-10*factor,y-8*factor,w+20*factor,77*factor);
    ctx.font=`500 ${13*factor}px Microsoft YaHei,sans-serif`;ctx.fillStyle=ink;ctx.textAlign="left";
    ctx.fillText("海拔（m）· 固定高程色带",x,y+8*factor);
    const gradient=ctx.createLinearGradient(x,0,x+w,0);
    for(let i=0;i<=24;i++)gradient.addColorStop(i/24,elevationColour(min+(max-min)*i/24).getStyle());
    ctx.fillStyle=gradient;ctx.fillRect(x,y+18*factor,w,12*factor);
    ctx.fillStyle=ink;ctx.textAlign="left";ctx.fillText(String(min),x,y+47*factor);
    ctx.textAlign="center";ctx.fillText(String(Math.round((min+max)/2)),x+w/2,y+47*factor);
    ctx.textAlign="right";ctx.fillText(String(max),x+w,y+47*factor);ctx.restore();
  }
  return {setMode,drawLegend,getState:()=>({mode:current,unit:"m",basis:"source DEM absolute elevation",range:[minimum,maximum],stops:elevationStops}),elevations};
}
