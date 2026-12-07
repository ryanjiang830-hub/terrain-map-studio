"""Prepare a polygon-clipped relief mesh for the terrain studio."""
import argparse
import hashlib
import json
import math
import struct
import warnings
from pathlib import Path

import numpy as np
import shapely as shp
from PIL import Image
from scipy.ndimage import map_coordinates
from shapely.geometry import shape
from shapely.ops import polylabel, transform

EARTH_RADIUS = 6378137.0
SNAP_METRES = 0.001
BEIJING_DISTRICTS = {
    "62558664B68263371825694": (110101, "东城区"),
    "62558664B44927070892501": (110102, "西城区"),
    "62558664B74959469394402": (110105, "朝阳区"),
    "62558664B41376651817616": (110106, "丰台区"),
    "62558664B36909562740020": (110107, "石景山区"),
    "62558664B9496053300630": (110108, "海淀区"),
    "62558664B30901166514475": (110109, "门头沟区"),
    "62558664B87645971027140": (110111, "房山区"),
    "62558664B64941001830154": (110112, "通州区"),
    "62558664B49463482757947": (110113, "顺义区"),
    "62558664B63350039287143": (110114, "昌平区"),
    "62558664B2086641718758": (110115, "大兴区"),
    "62558664B96311982000806": (110116, "怀柔区"),
    "62558664B33295885678407": (110117, "平谷区"),
    "62558664B69030319126397": (110118, "密云区"),
    "62558664B42427478122521": (110119, "延庆区"),
}


def project(lon, lat):
    return (EARTH_RADIUS * np.radians(lon),
            EARTH_RADIUS * np.arcsinh(np.tan(np.radians(lat))))


def inverse(x, y):
    return (np.degrees(x / EARTH_RADIUS),
            np.degrees(np.arctan(np.sinh(y / EARTH_RADIUS))))


def polygons(geom):
    if geom.geom_type == "Polygon" and not geom.is_empty:
        yield geom
    else:
        for part in getattr(geom, "geoms", ()):
            yield from polygons(part)


def read_boundary(path, region):
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    features = data["features"] if data["type"] == "FeatureCollection" else [data]
    if region:
        features = [f for f in features if f["properties"].get("region_id") == region]
    if len(features) != 1:
        raise ValueError("Select exactly one GeoJSON feature using --region.")
    geom = shape(features[0].get("geometry", features[0]))
    if (geom.geom_type not in ("Polygon", "MultiPolygon") or geom.is_empty
            or not geom.is_valid or not shp.box(-180, -85, 180, 85).covers(geom)):
        raise ValueError("Expected a valid WGS84 Polygon or MultiPolygon.")
    if geom.bounds[2] - geom.bounds[0] > 20 or geom.bounds[3] - geom.bounds[1] > 20:
        raise ValueError("Use a local or regional boundary less than 20 degrees wide and tall.")
    return shp.orient_polygons(shp.set_precision(transform(project, geom), SNAP_METRES))


def read_beijing_districts(path):
    features = json.loads(path.read_text(encoding="utf-8-sig"))["features"]
    districts = []
    for feature in features:
        source_id = feature["properties"]["shapeID"]
        if source_id in BEIJING_DISTRICTS:
            code, name = BEIJING_DISTRICTS[source_id]
            geometry = shp.set_precision(transform(project, shape(feature["geometry"])), SNAP_METRES)
            districts.append((code, name, source_id, geometry))
    if sorted(d[2] for d in districts) != sorted(BEIJING_DISTRICTS):
        raise ValueError("Expected exactly one source polygon for each of the 16 Beijing district codes.")
    return join_districts(districts)


def read_city_collection(path):
    data = json.loads(path.read_text(encoding="utf-8"))
    districts = []
    for feature in data["features"]:
        props = feature["properties"]
        geometry = shp.set_precision(transform(project, shape(feature["geometry"])), SNAP_METRES)
        districts.append((props["code"], props["name"], props["sourceId"], geometry))
    if len(districts) == 1 and data["cityCode"] == districts[0][0]:
        return shp.orient_polygons(districts[0][3]), [], 0
    return join_districts(districts)


def join_districts(districts):
    districts.sort(key=lambda item: item[0])
    geoms = [item[3] for item in districts]
    region = shp.orient_polygons(shp.union_all(geoms, grid_size=SNAP_METRES))
    overlap = abs(sum(g.area for g in geoms) - region.area)
    if not region.is_valid or region.geom_type not in ("Polygon", "MultiPolygon") or overlap > 1:
        raise ValueError("Districts do not partition a valid city geometry.")
    return region, districts, overlap


def district_overlay(region, districts, imagery_bounds, model_origin, extent, ground_extent, dem, nodata):
    if not districts:
        return {"lines": [], "markers": []}
    iw, south, east, north = imagery_bounds
    district_boundaries = shp.union_all([g.boundary for _, _, _, g in districts], grid_size=SNAP_METRES)
    internal = shp.line_merge(shp.difference(district_boundaries, region.boundary, grid_size=SNAP_METRES))
    paths = [internal] if internal.geom_type == "LineString" else list(internal.geoms)
    if not paths or any(line.geom_type != "LineString" or line.is_empty for line in paths):
        raise ValueError("The district layer does not contain shared interior lines.")
    lines = [
        [[round((x - iw) / (east - iw), 7), round((north - y) / (north - south), 7)] for x, y in line.coords]
        for line in paths
    ]
    anchors = [polylabel(max(polygons(g), key=lambda part: part.area), tolerance=50)
               for _, _, _, g in districts]
    if not all(g.contains(p) for (_, _, _, g), p in zip(districts, anchors)):
        raise ValueError("A district label point falls outside its own district.")
    heights, _, _ = elevations(dem, np.asarray([(p.x, p.y) for p in anchors]), nodata)
    origin_x, origin_y = model_origin
    markers = [
        {"code": code, "name": name, "sourceId": source_id, "wgs84": list(inverse(p.x, p.y)),
         "position": [(p.x - origin_x) / extent, float(z) / ground_extent, (origin_y - p.y) / extent]}
        for (code, name, source_id, _), p, z in zip(districts, anchors, heights)
    ]
    return {"lines": lines, "markers": markers}


def make_surface(region, divisions):
    west, south, east, north = region.bounds
    spacing = max(east - west, north - south) / divisions
    xs = np.round(np.linspace(west, east, math.ceil((east - west) / spacing) + 1), 3)
    ys = np.round(np.linspace(south, north, math.ceil((north - south) / spacing) + 1), 3)
    xx, yy = np.meshgrid(xs[:-1], ys[:-1])
    xe, yn = np.meshgrid(xs[1:], ys[1:])
    cells = shp.box(xx.ravel(), yy.ravel(), xe.ravel(), yn.ravel())
    shp.prepare(region)
    inside = shp.covers(region, cells)
    intersect = shp.intersects(region, cells) & ~inside
    vertices = {}
    xy = []
    indices = []

    def vertex(x, y):
        key = (round(x, 6), round(y, 6))
        if key not in vertices:
            vertices[key] = len(xy)
            xy.append(key)
        return vertices[key]

    for i in np.flatnonzero(inside):
        a = vertex(xx.flat[i], yy.flat[i])
        b = vertex(xe.flat[i], yy.flat[i])
        c = vertex(xe.flat[i], yn.flat[i])
        d = vertex(xx.flat[i], yn.flat[i])
        indices.extend((a, b, c, a, c, d))

    for geom in shp.intersection(cells[intersect], region, grid_size=SNAP_METRES):
        for polygon in polygons(geom):
            triangles = shp.orient_polygons(shp.constrained_delaunay_triangles(polygon))
            for triangle in triangles.geoms:
                indices.extend(vertex(x, y) for x, y in list(triangle.exterior.coords)[:3])

    coords = np.asarray(xy, dtype=np.float64)
    faces = np.asarray(indices, dtype="<u4").reshape(-1, 3)
    a, b, c = (coords[faces[:, i]] for i in range(3))
    first, second = b - a, c - a
    triangle_areas = (first[:, 0] * second[:, 1] - first[:, 1] * second[:, 0]) / 2
    if np.any(triangle_areas < -1e-3):
        raise ValueError("Top mesh winding is inconsistent.")
    faces = faces[triangle_areas > 1e-6]
    relative_error = abs(triangle_areas.sum() - region.area) / region.area
    if relative_error > 1e-7:
        raise ValueError(f"Clipped triangle area differs from the input: {relative_error:g}")

    # Every single-use top edge is a sidewall seam. Double-use edges are internal.
    directed = np.concatenate((faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]))
    _, first_edge, counts = np.unique(np.sort(directed, axis=1), axis=0, return_index=True, return_counts=True)
    perimeter = directed[first_edge[counts == 1]]
    if counts.max() > 2:
        raise ValueError("Mesh contains a non-manifold edge.")
    segment_start, segment_end = coords[perimeter[:, 0]], coords[perimeter[:, 1]]
    seam = shp.linestrings(np.stack((segment_start, segment_end), axis=1))
    seam_dist = shp.distance(shp.line_interpolate_point(seam, 0.5, normalized=True), region.boundary)
    seam_length = float(shp.length(seam).sum())
    if seam_dist.max() > 0.02 or abs(seam_length - region.length) > 0.25:
        raise ValueError(f"Boundary seam mismatch: {seam_dist.max():.4f} m, length {seam_length-region.length:.4f} m")
    return coords, faces, perimeter, relative_error, float(seam_dist.max())


def elevations(path, xy, nodata):
    lon, lat = inverse(xy[:, 0], xy[:, 1])
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", category=Image.DecompressionBombWarning)
        with Image.open(path) as image:
            tags = image.tag_v2
            keys = tags[34735]
            values = {key: value for key, location, count, value in
                      zip(keys[4::4], keys[5::4], keys[6::4], keys[7::4])
                      if location == 0 and count == 1}
            geographic = values.get(2048) == 4326
            mercator = values.get(3072) == 3857
            if not (geographic or mercator) or values.get(1025) != 1 or 34264 in tags:
                raise ValueError("DEM must be north-up EPSG:4326 or EPSG:3857, PixelIsArea.")
            dx, dy, _ = tags[33550]
            col, row, _, left, top, _ = tags[33922]
            eastings, northings = (lon, lat) if geographic else (xy[:, 0], xy[:, 1])
            x = (eastings - left) / dx + col - 0.5
            y = (top - northings) / dy + row - 0.5
            x0, y0 = int(np.floor(x.min())), int(np.floor(y.min()))
            x1, y1 = int(np.ceil(x.max())) + 1, int(np.ceil(y.max())) + 1
            if not (0 <= x0 < x1 <= image.width and 0 <= y0 < y1 <= image.height):
                raise ValueError("The DEM does not cover the entire boundary.")
            values = np.array(image.crop((x0, y0, x1, y1)), dtype=np.float32)
            if values.ndim != 2:
                raise ValueError("Expected one elevation band.")
            declared = tags.get(42113)
            for sentinel in (nodata, float(declared) if declared is not None else None):
                if sentinel is not None:
                    values[values == sentinel] = np.nan
    heights = map_coordinates(values, [y - y0, x - x0], order=1, prefilter=False)
    if not np.isfinite(heights).all():
        raise ValueError(f"{np.count_nonzero(~np.isfinite(heights))} surface vertices touch invalid DEM cells.")
    return heights, [dx, dy], 4326 if geographic else 3857


def checksum(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    boundary_group = parser.add_mutually_exclusive_group(required=True)
    boundary_group.add_argument("--boundary", type=Path)
    boundary_group.add_argument("--beijing-adm3", type=Path, help="Pinned geoBoundaries 9469f09 CHN ADM3 GeoJSON.")
    boundary_group.add_argument("--city-collection", type=Path, help="Named city or same-source district features.")
    parser.add_argument("--region", help="Match the GeoJSON property region_id.")
    parser.add_argument("--dem", type=Path, required=True)
    parser.add_argument("--nodata", type=float)
    parser.add_argument("--imagery", type=Path, required=True)
    parser.add_argument("--bbox3857", type=float, nargs=4, required=True)
    parser.add_argument("--output", type=Path, required=True, help="Output stem for .bin and .json.")
    parser.add_argument("--divisions", type=int, default=560)
    args = parser.parse_args()
    if not 40 <= args.divisions <= 1200:
        parser.error("--divisions must be between 40 and 1200")
    if args.beijing_adm3:
        region, districts, overlap = read_beijing_districts(args.beijing_adm3)
    elif args.city_collection:
        region, districts, overlap = read_city_collection(args.city_collection)
    else:
        region = read_boundary(args.boundary, args.region)
    west, south, east, north = region.bounds
    iw, ilat, ie, inorth = args.bbox3857
    tolerance = 0.002  # The image service accepts bounds rounded to millimetres.
    if not (iw <= west + tolerance and ilat <= south + tolerance
            and ie >= east - tolerance and inorth >= north - tolerance):
        raise ValueError("The declared EPSG:3857 image extent does not cover the boundary.")
    with Image.open(args.imagery) as texture:
        texture.verify()
        image_size = list(texture.size)
    xy, faces, edges, area_error, seam_distance = make_surface(region, args.divisions)
    heights, grid, dem_epsg = elevations(args.dem, xy, args.nodata)
    origin_x, origin_y = (west + east) / 2, (south + north) / 2
    extent = max(east - west, north - south)
    ground_extent = extent * np.cos(np.radians(inverse(origin_x, origin_y)[1]))
    xyz = np.column_stack(((xy[:, 0] - origin_x) / extent, heights / ground_extent,
                           (origin_y - xy[:, 1]) / extent)).astype("<f4")
    uv = np.column_stack(((xy[:, 0] - iw) / (ie - iw),
                          (xy[:, 1] - ilat) / (inorth - ilat))).clip(0, 1).astype("<f4")
    boundary_path = args.beijing_adm3 or args.city_collection or args.boundary
    overlay = None
    if args.beijing_adm3 or args.city_collection:
        overlay = district_overlay(region, districts, args.bbox3857, (origin_x, origin_y), extent,
                                   ground_extent, args.dem, args.nodata)
        overlay_path = args.output.with_suffix(".districts.json")
        overlay_path.write_text(json.dumps(overlay, ensure_ascii=False, separators=(",", ":")) + "\n",
                                encoding="utf-8")
    with args.output.with_suffix(".bin").open("wb") as stream:
        stream.write(struct.pack("<3I", len(xyz), faces.size, edges.size))
        for array in (xyz, uv, faces, edges):
            stream.write(array.tobytes())
    meta = {
        "region": "Beijing" if args.beijing_adm3 else args.region,
        "boundary": {"file": boundary_path.name, "sha256": checksum(boundary_path),
                     "wgs84Bounds": [*inverse(west, south), *inverse(east, north)]},
        "dem": {"file": args.dem.name, "sha256": checksum(args.dem), "grid": grid, "epsg": dem_epsg,
                "sampledRange": [float(heights.min()), float(heights.max())], "assumedNoData": args.nodata},
        "imagery": {"file": args.imagery.name, "sha256": checksum(args.imagery),
                    "epsg3857Bounds": args.bbox3857, "imagePixels": image_size},
        "mesh": {"vertices": len(xyz), "triangles": len(faces), "wallSegments": len(edges),
                 "maxGridMetresAtCentre": float(ground_extent / args.divisions),
                 "relativeAreaError": area_error, "maxWallSeamErrorMercatorMetres": seam_distance},
    }
    if overlay:
        meta["districts"] = {"file": overlay_path.name, "count": len(overlay["markers"]),
                             "internalLineStrings": len(overlay["lines"]),
                             "overlapSquareMercatorMetres": overlap,
                             "sourceVersion": "geoBoundaries 9469f09 CHN ADM3; 2017",
                             "markerType": "interior cartographic point"}
    args.output.with_suffix(".json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(meta, indent=2))


if __name__ == "__main__":
    main()
