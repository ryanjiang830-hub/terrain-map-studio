"""Apply real Terrarium elevations and licensed EOX imagery to national meshes."""
import argparse
import hashlib
import io
import json
import math
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import numpy as np
from PIL import Image

ROOT=Path(__file__).resolve().parent
WORLD=40075016.68557849
locks={}
locks_guard=threading.Lock()
CACHE=None


def read_image(url, path, fmt):
    with locks_guard:
        lock=locks.setdefault(str(path),threading.Lock())
    with lock:
        if path.exists():
            raw=path.read_bytes()
            with Image.open(io.BytesIO(raw)) as image:
                image.verify()
            return raw
        for attempt in range(3):
            try:
                with urlopen(Request(url,headers={"User-Agent":"TerrainStudio/1.0"}),timeout=40) as response:
                    raw=response.read()
                with Image.open(io.BytesIO(raw)) as image:
                    if image.format!=fmt:raise ValueError("Unexpected raster format")
                    image.verify()
                path.parent.mkdir(parents=True,exist_ok=True)
                stage=path.with_suffix(path.suffix+".partial")
                stage.write_bytes(raw);stage.replace(path)
                return raw
            except Exception:
                if attempt==2:raise
                time.sleep(.5*(attempt+1))


@lru_cache(maxsize=256)
def tile(zoom,x,y):
    path=CACHE/"terrarium"/str(zoom)/str(x)/f"{y}.png"
    raw=read_image(f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{zoom}/{x}/{y}.png",path,"PNG")
    with Image.open(io.BytesIO(raw)) as image:
        if image.size!=(256,256):raise ValueError("Unexpected terrain tile dimensions")
        rgb=np.array(image.convert("RGB"),dtype=np.float32)
    return rgb[:,:,0]*256+rgb[:,:,1]+rgb[:,:,2]/256-32768


def heights(xs,ys,zoom):
    pixel_world=256*2**zoom
    px=(xs/WORLD+.5)*pixel_world-.5
    py=(.5-ys/WORLD)*pixel_world-.5
    x0,y0=np.floor(px).astype(np.int64),np.floor(py).astype(np.int64)
    fx,fy=px-x0,py-y0
    result=np.zeros(len(xs),dtype=np.float64)
    used=set()
    for dx,dy,weight in [(0,0,(1-fx)*(1-fy)),(1,0,fx*(1-fy)),(0,1,(1-fx)*fy),(1,1,fx*fy)]:
        ix,iy=x0+dx,y0+dy
        tx,ty=ix//256,iy//256
        keys=np.unique(np.column_stack((tx,ty)),axis=0)
        for x,y in keys:
            mask=(tx==x)&(ty==y)
            values=tile(zoom,int(x),int(y))[iy[mask]%256,ix[mask]%256]
            if not np.isfinite(values).all() or np.any(values<=-32767):
                raise ValueError("DEM has missing elevations; no synthetic replacement applied")
            result[mask]+=values*weight[mask]
            used.add((zoom,int(x),int(y)))
    return result,used


def bake(entry):
    model=ROOT/entry["model"]
    meta=json.loads(model.read_text(encoding="utf-8"))
    west,south,east,north=meta["imagery"]["epsg3857Bounds"]
    extent=max(east-west,north-south)
    zoom=max(6,min(11,math.floor(math.log2(3*WORLD/extent))))
    raster_key=hashlib.sha256((meta["cacheKey"]+f"|z{zoom}|EOX2016|512|national-raster-v1").encode()).hexdigest()
    imagery=model.with_name(model.stem+"-imagery.jpg")
    if meta.get("rasterKey")==raster_key and imagery.exists():
        return entry
    binary=bytearray(model.with_suffix(".bin").read_bytes())
    count,_,_=np.frombuffer(binary,dtype="<u4",count=3)
    positions=np.frombuffer(binary,dtype="<f4",count=int(count)*3,offset=12).reshape(-1,3)
    uvs=np.frombuffer(binary,dtype="<f4",count=int(count)*2,offset=12+int(count)*12).reshape(-1,2)
    xs=west+uvs[:,0].astype(np.float64)*(east-west)
    ys=south+uvs[:,1].astype(np.float64)*(north-south)
    sampled,used=heights(xs,ys,zoom)
    centre_y=(south+north)/2
    ground=extent/np.cosh(centre_y/6378137)
    positions[:,1]=sampled/ground
    district_path=model.parent/meta["districts"]["file"]
    districts=json.loads(district_path.read_text(encoding="utf-8"))
    markers=districts["markers"]
    if markers:
        marker_x=np.array([p["position"][0]*extent+(west+east)/2 for p in markers])
        marker_y=np.array([(south+north)/2-p["position"][2]*extent for p in markers])
        marker_z,marker_tiles=heights(marker_x,marker_y,zoom)
        used|=marker_tiles
        for marker,z in zip(markers,marker_z):marker["position"][1]=float(z/ground)
    url="https://tiles.maps.eox.at/wms?"+urlencode({"SERVICE":"WMS","VERSION":"1.1.1","REQUEST":"GetMap",
        "LAYERS":"s2cloudless_3857","STYLES":"","SRS":"EPSG:3857","BBOX":",".join(map(str,[west,south,east,north])),
        "WIDTH":512,"HEIGHT":512,"FORMAT":"image/jpeg"})
    raw=read_image(url,CACHE/"imagery"/(entry["code"]+"-"+raster_key[:12]+".jpg"),"JPEG")
    tile_hashes=[]
    for z,x,y in sorted(used):
        path=CACHE/"terrarium"/str(z)/str(x)/f"{y}.png"
        tile_hashes.append({"tile":[z,x,y],"sha256":hashlib.sha256(path.read_bytes()).hexdigest()})
    meta["dem"]={"file":f"Mapzen-Terrarium-z{zoom}","zoom":zoom,"grid":[WORLD/(2**zoom*256)]*2,
        "epsg":3857,"sampledRange":[float(sampled.min()),float(sampled.max())],"assumedNoData":None,
        "source":"https://registry.opendata.aws/terrain-tiles/","sourceTiles":tile_hashes,
        "sha256":hashlib.sha256(json.dumps(tile_hashes,sort_keys=True).encode()).hexdigest()}
    meta["imagery"].update({"file":imagery.name,"sha256":hashlib.sha256(raw).hexdigest(),"imagePixels":[512,512],
        "wmsUrl":url,"year":2016,"license":"CC BY 4.0","source":"EOX Sentinel-2 cloudless 2016"})
    meta["runtime"]=False;meta["rasterKey"]=raster_key;meta["rasterReady"]=True
    model.with_suffix(".bin").write_bytes(binary)
    district_path.write_text(json.dumps(districts,ensure_ascii=False,separators=(",",":")),encoding="utf-8")
    imagery.write_bytes(raw)
    model.write_text(json.dumps(meta,ensure_ascii=False,separators=(",",":")),encoding="utf-8")
    return entry


def main(cache,workers):
    global CACHE
    CACHE=cache;CACHE.mkdir(parents=True,exist_ok=True)
    path=ROOT/"national-models.json"
    entries=json.loads(path.read_text(encoding="utf-8"))
    # Include previous failed/draft entries when resuming an interrupted batch.
    for model in (ROOT/"national").glob("*.json"):
        if model.name.count(".")!=1 or not model.stem.isdigit():continue
        if model.stem not in {e["code"] for e in entries}:
            meta=json.loads(model.read_text(encoding="utf-8"))
            entries.append({"code":model.stem,"name":meta["region"],"model":"national/"+model.name,
                "level":"province" if model.stem.endswith("0000") and model.stem[:2] not in ["11","12","31","50","71","81","82"] else "city",
                "districts":meta["entryDistricts"],"towns":[],"dem":"Mapzen Terrain Tiles",
                "boundaryCredit":"GeoCode 开源区界（来源标注天地图，年份未披露）","catalogue":"行政代码关联；区界年份未披露"})
    ready,failures=[],[]
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures={pool.submit(bake,entry):entry for entry in entries}
        for index,future in enumerate(as_completed(futures),1):
            entry=futures[future]
            try:
                entry=future.result();entry["runtime"]=False
                entry["dem"]="Mapzen Terrain Tiles（真实高程）";ready.append(entry)
                if index%10==0:print(f"BAKED {index}/{len(entries)} ready={len(ready)}",flush=True)
            except Exception as error:
                failures.append({"code":entry["code"],"name":entry["name"],"error":str(error)})
                print(f"FAIL {entry['code']}: {error}",flush=True)
    ready.sort(key=lambda x:x["code"])
    path.write_text(json.dumps(ready,ensure_ascii=False,separators=(",",":")),encoding="utf-8")
    coverage_path=ROOT/"national-coverage.json"
    coverage=json.loads(coverage_path.read_text(encoding="utf-8"))
    coverage.update({"rasterReadyRegions":len(ready),"rasterFailures":failures,"runtimeRegions":0,
        "imagery":"EOX Sentinel-2 2016, 512 square, CC BY 4.0","terrain":"Mapzen Terrarium, region-adaptive zoom 6..11"})
    coverage_path.write_text(json.dumps(coverage,ensure_ascii=False,indent=2),encoding="utf-8")
    print(f"RESULT raster-ready={len(ready)} failed={len(failures)}",flush=True)
    if failures:raise SystemExit(1)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache",type=Path,required=True)
    parser.add_argument("--workers",type=int,default=4)
    args=parser.parse_args()
    main(args.cache,args.workers)
