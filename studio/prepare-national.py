"""Prepare clipped meshes for bake-national.py to cache real DEM and imagery."""
import argparse
import hashlib
import json
import math
import runpy
import struct
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

import numpy as np
import shapely as shp
from shapely.geometry import shape, mapping
from shapely.ops import transform, unary_union

ROOT = Path(__file__).resolve().parent
H = runpy.run_path(str(ROOT / "prepare-relief.py"))
R = 6378137.0
DIVISIONS = 144


def lines_of(geometry):
    if geometry.is_empty:
        return
    if geometry.geom_type in ("LineString", "LinearRing"):
        yield list(geometry.coords)
    else:
        for part in getattr(geometry, "geoms", []):
            yield from lines_of(part)


def prepare(job):
    entry, region_feature, children, source_hash = job
    code = entry["code"]
    stem = ROOT / "national" / code
    key = hashlib.sha256(json.dumps([region_feature, children, DIVISIONS, "national-v1"],
                                    sort_keys=True).encode()).hexdigest()
    if stem.with_suffix(".json").is_file():
        old = json.loads(stem.with_suffix(".json").read_text(encoding="utf-8"))
        if old.get("cacheKey") == key and stem.with_suffix(".bin").is_file():
            return entry, old["mesh"]
    region = shp.set_precision(transform(H["project"], shape(region_feature["geometry"])), 0.001)
    if not region.is_valid or region.is_empty:
        raise ValueError(f"Invalid region {code}")
    west, south, east, north = region.bounds
    extent = max(east - west, north - south)
    centre_x, centre_y = (west + east) / 2, (south + north) / 2
    ground = extent / np.cosh(centre_y / R)
    xy, faces, edges, area_error, seam_error = H["make_surface"](region, DIVISIONS)
    xyz = np.column_stack(((xy[:, 0] - centre_x) / extent, np.zeros(len(xy)),
                           (centre_y - xy[:, 1]) / extent)).astype("<f4")
    uv = np.column_stack(((xy[:, 0] - west) / (east - west),
                          (xy[:, 1] - south) / (north - south))).clip(0, 1).astype("<f4")
    with stem.with_suffix(".bin").open("wb") as stream:
        stream.write(struct.pack("<3I", len(xyz), faces.size, edges.size))
        for array in (xyz, uv, faces, edges):
            stream.write(array.tobytes())
    markers, polygons, districts, geoms = [], [], [], []
    for child in children:
        props = child["properties"]
        g = shp.set_precision(transform(H["project"], shape(child["geometry"])), 0.001)
        g = g.intersection(region)
        parts = list(H["polygons"](g))
        if not parts:
            continue
        g = unary_union(parts)
        if g.area < 1:
            continue
        anchor = g.representative_point()
        name, child_code = props["name"], str(props["adcode"])
        districts.append([child_code, name])
        geoms.append(g)
        markers.append({"code":child_code,"name":name,"sourceId":child_code,
                        "wgs84":list(H["inverse"](anchor.x,anchor.y)),
                        "position":[(anchor.x-centre_x)/extent,0,(centre_y-anchor.y)/extent]})
        polygons.append({"code":child_code,"name":name,"polygons":[
            [[[(x-west)/(east-west),(north-y)/(north-south)] for x,y in ring.coords]
             for ring in [p.exterior,*p.interiors]] for p in parts]})
    linework = unary_union([g.boundary for g in geoms]).difference(region.boundary) if geoms else shp.GeometryCollection()
    lines = [[[(x-west)/(east-west),(north-y)/(north-south)] for x,y in line] for line in lines_of(linework)]
    stem.with_suffix(".districts.json").write_text(json.dumps({"lines":lines,"markers":markers},
        ensure_ascii=False,separators=(",",":")),encoding="utf-8")
    stem.with_suffix(".polygons.json").write_text(json.dumps({"districts":polygons},
        ensure_ascii=False,separators=(",",":")),encoding="utf-8")
    entry["districts"] = districts
    covered = unary_union(geoms).area / region.area if geoms else 0
    metadata = {
        "runtime":True,"cacheKey":key,
        "region":entry["name"],
        "boundary":{"file":"GeoCode China administrative boundaries","sha256":source_hash,
                    "wgs84Bounds":[*H["inverse"](west,south),*H["inverse"](east,north)]},
        "dem":{"file":"Mapzen Terrarium, on demand","sampledRange":None,"assumedNoData":None},
        "imagery":{"file":None,"epsg3857Bounds":[west,south,east,north],"imagePixels":[768,768]},
        "mesh":{"vertices":len(xyz),"triangles":len(faces),"wallSegments":len(edges),
                "maxGridMetresAtCentre":float(ground/DIVISIONS),"relativeAreaError":area_error,
                "maxWallSeamErrorMercatorMetres":seam_error},
        "districts":{"file":code+".districts.json","count":len(markers),"sourceVersion":"GeoCode / Tianditu attribution, date not disclosed",
                     "markerType":"interior cartographic point","coverageRatio":float(covered)},
        "sources":{"crs":"EPSG:4326 per upstream documentation","dataDate":"not disclosed",
                   "repository":"https://github.com/zzhonglei/GeoCode-Release","license":"MIT, upstream repository"},
        "entryDistricts":districts,
    }
    stem.with_suffix(".json").write_text(json.dumps(metadata,ensure_ascii=False,separators=(",",":")),encoding="utf-8")
    return entry, metadata["mesh"]


def main(source, workers, codes=None):
    (ROOT/"national").mkdir(exist_ok=True)
    levels = {level:json.loads((source/f"china_{level}.geojson").read_text(encoding="utf-8"))["features"]
              for level in ["province","city","county"]}
    original = json.loads((ROOT/"cities.json").read_text(encoding="utf-8"))
    old_codes = {c["code"] for c in original}
    catalogue = json.loads((ROOT/"national-catalogue.json").read_text(encoding="utf-8"))
    target, names = {}, {}
    for province in catalogue:
        pc = str(province["c"])
        names[pc+"0000"] = province["n"]
        if pc in ["11","12","31","50"]:
            target[pc+"0000"] = province["n"]
        for city in province["ch"]:
            cc = str(city["c"]).ljust(6,"0")
            names[cc] = city["n"]
            if pc not in ["11","12","31","50"]:
                target[cc] = city["n"]
            for county in city.get("ch",[]):
                names[str(county["c"])] = county["n"]
    city_features = {str(f["properties"]["adcode"]):f for f in levels["city"]
                     if str(f["properties"]["adcode"]) in target or str(f["properties"]["adcode"])[:2] in ["71","81","82"]}
    regions = dict(city_features)
    for f in levels["province"]:
        regions.setdefault(str(f["properties"]["adcode"]), f)
    county_features = {str(f["properties"]["adcode"]):f for f in levels["county"]}
    source_hash = hashlib.sha256(b"".join((source/f"china_{level}.geojson").read_bytes()
        for level in ["province","city","county"])).hexdigest()
    jobs, ready, failures = [], [], []
    for code, feature in regions.items():
        if code in old_codes or (codes and code not in codes):
            continue
        province = code not in city_features
        if province:
            children = [f for child,f in city_features.items() if child.startswith(code[:2]) and child != code]
        else:
            prefix = code[:2] if code[:2] in ["11","12","31","50","71","81","82"] else code[:4]
            children = [f for child,f in county_features.items() if child.startswith(prefix) and child != code]
        for child in children:
            cp = child["properties"]
            cp["name"] = names.get(str(cp["adcode"]),cp["name"])
        entry = {"code":code,"name":names.get(code,feature["properties"]["name"]),
                 "model":f"national/{code}.json","runtime":True,"level":"province" if province else "city",
                 "dem":"Mapzen Terrain Tiles（按需读取）","towns":[],"districts":[],
                 "boundaryCredit":"GeoCode 开源区界（来源标注天地图，年份未披露）",
                 "catalogue":"行政代码关联；区界年份未披露"}
        jobs.append((entry,feature,children,source_hash))
    if codes:
        missing_codes = codes - {job[0]["code"] for job in jobs}
        if missing_codes:
            raise SystemExit("No buildable boundary for: " + ", ".join(sorted(missing_codes)))
    with ProcessPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(prepare,job):job[0] for job in jobs}
        for index,future in enumerate(as_completed(futures),1):
            entry = futures[future]
            try:
                result,stats = future.result()
                # Cached models preserve the exact subordinate unit list.
                if not result["districts"]:
                    result["districts"] = json.loads((ROOT/result["model"]).read_text(encoding="utf-8"))["entryDistricts"]
                ready.append(result)
                if index%20==0:print(f"PREPARED {index}/{len(jobs)}",flush=True)
            except Exception as error:
                failures.append({"code":entry["code"],"name":entry["name"],"error":str(error)})
                print(f"FAIL {entry['code']}: {error}",flush=True)
    ready.sort(key=lambda x:x["code"])
    (ROOT/"national-models.json").write_text(json.dumps(ready,ensure_ascii=False,separators=(",",":")),encoding="utf-8")
    missing = [{"code":code,"name":name,"reason":"source boundary not available"} for code,name in target.items()
               if code not in regions and code not in old_codes]
    report = {"source":json.loads((source/"source.json").read_text()),"targetMainlandPlaces":len(target),
              "compiledPilots":len(original),"runtimeRegions":len(ready),"missing":missing,"failures":failures}
    (ROOT/"national-coverage.json").write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding="utf-8")
    (ROOT/"national-source-LICENSE.txt").write_bytes((source/"LICENSE.txt").read_bytes())
    print(f"RESULT runtime={len(ready)} missing={len(missing)} failed={len(failures)}",flush=True)
    if failures:
        raise SystemExit(1)


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--source",type=Path,required=True)
    p.add_argument("--workers",type=int,default=4)
    p.add_argument("--code",action="append",help="Limit construction to a region code in a fresh build directory. Repeat for multiple regions.")
    args=p.parse_args()
    main(args.source,args.workers,set(args.code or []))
