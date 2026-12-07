"""Apply documented, unchanged-extent county-to-city code/name updates only.

Run after prepare-national.py and bake-national.py. Never merges or fabricates
geometry for changes whose complete updated boundary has not been verified.
"""
import json
from pathlib import Path

ROOT=Path(__file__).resolve().parent

def apply():
    updates=json.loads((ROOT/'region-updates.json').read_bytes())
    catalogue_path=ROOT/'national-models.json'
    entries=json.loads(catalogue_path.read_bytes())
    count=0
    for entry in entries:
        aliases={old:a for old,a in updates['codeAliases'].items() if a['parent']==entry['code']}
        if not aliases:continue
        model=ROOT/entry['model'];meta=json.loads(model.read_bytes())
        def row(values):
            code=str(values[0]);alias=aliases.get(code)
            return [alias['code'],alias['name'],*values[2:]] if alias else values
        entry['districts']=[row(v) for v in entry['districts']]
        meta['entryDistricts']=[row(v) for v in meta['entryDistricts']]
        district_path=model.parent/meta['districts']['file'];districts=json.loads(district_path.read_bytes())
        polygon_path=model.with_suffix('.polygons.json');polygons=json.loads(polygon_path.read_bytes())
        for feature in [*districts['markers'],*polygons['districts']]:
            old=str(feature['code']);alias=aliases.get(old)
            if alias:
                feature['originalCode']=old;feature['code']=alias['code'];feature['name']=alias['name']
        info=updates['regions'][entry['code']]
        meta['administrativeUpdates']=[{'oldCode':old,'code':a['code'],'name':a['name'],'geometryUnchanged':True,'source':info['url']} for old,a in aliases.items()]
        entry['catalogue']='2023撤县设市名称及代码已核验；沿用原县区域；区界年份未披露'
        for path,value in [(model,meta),(district_path,districts),(polygon_path,polygons)]:
            path.write_text(json.dumps(value,ensure_ascii=False,separators=(',',':')),encoding='utf8')
        count+=1
    catalogue_path.write_text(json.dumps(entries,ensure_ascii=False,separators=(',',':')),encoding='utf8')
    coverage_path=ROOT/'national-coverage.json'
    coverage=json.loads(coverage_path.read_bytes())
    coverage['administrativeVerification']={'checkedAt':updates['checkedAt'],'codeAliases':updates['codeAliases'],
        'knownChangedSubdivisionsWithoutNewGeometry':[code for code,info in updates['regions'].items() if info.get('boundaryWarning')],
        'grasslakeOfficialTownships':len(updates['regions']['659013']['townships']),
        'sourceDetails':'region-updates.json','allRegionsCurrentLegalBoundariesVerified':False}
    coverage_path.write_text(json.dumps(coverage,ensure_ascii=False,indent=2),encoding='utf8')
    print(f'Updated {count} city catalogues and label files; DEM, imagery and all geometry unchanged.')

if __name__=='__main__':apply()
