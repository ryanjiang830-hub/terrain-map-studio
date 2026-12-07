export function installViewport({getCamera,setCamera}) {
  const byId=id=>document.getElementById(id);
  const mobile=matchMedia("(max-width:900px)"),panel=byId("workflow-panel");
  const opener=byId("toggle-workflow"),backdrop=byId("drawer-backdrop");
  let drawerOpen=false;
  function setDrawer(open) {
    drawerOpen=mobile.matches&&open;
    panel.dataset.open=String(drawerOpen);
    panel.inert=mobile.matches&&!drawerOpen;
    opener.setAttribute("aria-expanded",String(drawerOpen));
    backdrop.hidden=!drawerOpen;
    if(drawerOpen) {
      panel.setAttribute("role","dialog");panel.setAttribute("aria-modal","true");
      byId("close-workflow").focus();
    }else {
      panel.removeAttribute("role");panel.removeAttribute("aria-modal");
    }
  }
  opener.onclick=()=>setDrawer(!drawerOpen);
  byId("close-workflow").onclick=()=>{setDrawer(false);opener.focus();};
  backdrop.onclick=()=>{setDrawer(false);opener.focus();};
  mobile.addEventListener("change",()=>setDrawer(false));
  document.addEventListener("keydown",event=>{
    if(!drawerOpen)return;
    if(event.key==="Escape") {event.preventDefault();setDrawer(false);opener.focus();}
    if(event.key==="Tab") {
      const items=[...panel.querySelectorAll("button,input,select,textarea,summary,a[href]")]
        .filter(el=>!el.disabled&&el.getClientRects().length);
      const first=items[0],last=items.at(-1);
      if(event.shiftKey&&document.activeElement===first) {event.preventDefault();last.focus();}
      else if(!event.shiftKey&&document.activeElement===last) {event.preventDefault();first.focus();}
    }
  });
  setDrawer(false);
  for(const [id,key,divisor] of [["camera-zoom","zoom",100],["camera-yaw","yaw",1],["camera-pitch","pitch",1]]) {
    byId(id).disabled=false;
    byId(id).oninput=()=>setCamera({[key]:Number(byId(id).value)/divisor});
  }
  for(const [id,factor] of [["zoom-in",1.15],["zoom-out",1/1.15]]) {
    byId(id).disabled=false;byId(id).onclick=()=>setCamera({zoom:getCamera().zoom*factor});
  }
  byId("fit-map").disabled=false;
  byId("fit-map").onclick=()=>setCamera({zoom:1.04});
  function sync() {
    const pose=getCamera();
    for(const [id,output,value,unit] of [
      ["camera-zoom","zoom-value",Math.round(pose.zoom*100),"%"],
      ["camera-yaw","yaw-value",Math.round(pose.yaw),"°"],
      ["camera-pitch","pitch-value",Math.round(pose.pitch),"°"]
    ]) {byId(id).value=value;byId(output).value=value+unit;}
  }
  sync();
  return {sync};
}
