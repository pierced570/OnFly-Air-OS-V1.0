#!/usr/bin/env python3
"""
Pull cargo van, courier and small truck carriers for the whole US from the
public federal trucking registry (data.transportation.gov, no key needed).

    python3 scripts/pull-us-vans.py --zips zips.json
    npm run import:ground

zips.json is {"40010": [lat, lon], ...}; the npm package `us-zips` has one.

Writes (data/ground/):
  us_vans.csv          carriers that are not in onfly_ground_vans.csv
  registry_check.csv   for every row of onfly_ground_vans.csv: still registered?
                       and where it is

Who gets in: live for-hire authority, insurance on file with the government,
an active registration updated lately, hauls general freight, has a phone.
Who stays out: movers, tow and car haulers, trash, livestock, people, Amazon
route fleets, tractor-trailer fleets, and mail-drop addresses (a street address
shared by many carriers). A phone from a far-away area code counts against a
carrier, and rules it out where it would be there only to fill a thin spot.

A carrier insured at the $300,000 level is one that runs only vehicles under
10,001 lb: vans and pickups. That is how a van is told from a big truck.

A place on this list is a lead, not an approval. Nobody is contacted.
"""

import argparse
import collections
import concurrent.futures as futures
import csv
import json
import math
import os
import re
import subprocess
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GROUND = os.path.join(ROOT, 'data', 'ground')
CENSUS, AUTHORITY = 'az4n-8mr2', '6eyk-hxee'
STATES = set(
    'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ '
    'NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC'.split()
)
VAN, EXPEDITE, COURIER = 'Sprinter / cargo van', 'Expedite', 'Courier'
HOT_SHOT, AIR, SMALL = 'Hot shot (pickup and flatbed)', 'Air freight and AOG', 'Small truck'

MAX_PER_AREA = 30  # an area is about 40 by 40 miles
WANTED_NEARBY = 6  # every airport should have this many within NEARBY_MI
NEARBY_MI = 75
MAIL_DROP = 12  # this many registered companies at one street address is a mail drop
LOCAL_PHONE_MI = 300
TOLL_FREE = {'800', '833', '844', '855', '866', '877', '888'}

IS_AIR = re.compile(r'\bAOG\b|AIR ?FREIGHT|AIR ?CARGO|AVIATION|AIRPORT')
IS_EXPEDITE = re.compile(r'EXPEDIT|EXPDIT|XPEDIT|\bRUSH\b|SAME ?DAY|TIME ?CRITICAL|ON ?DEMAND|HOT ?RUN|PRIORITY|\bASAP\b')
IS_COURIER = re.compile(r'COURIER|MESSENGER')
IS_DELIVERY = re.compile(r'DELIVER|PARCEL|PACKAGE|EXPRESS')
IS_HOT_SHOT = re.compile(r'HOT ?SHOT|FLATBED')
IS_VAN = re.compile(r'SPRINTER|CARGO VAN|\bVANS?\b')
OTHER_TRADE = re.compile(
    r'MOVING|MOVERS?\b|RELOCATION|JUNK|TOWING|\bTOW\b|AUTO ?TRANSPORT|CAR ?HAUL|WRECKER|ROADSIDE|RECOVERY|LANDSCAP|LAWN|'
    r'ROOFING|PLUMB|CONSTRUCTION|CONCRETE|PAVING|EXCAVAT|LIVESTOCK|CATTLE|HORSE|EQUINE|FARM|RANCH|MOBILE HOME|MODULAR|'
    r'\bRV\b|BOAT|MARINE|LIMO|SHUTTLE|CHARTER|\bTAXI|PET TRANSPORT|\bPETS?\b|AMAZON|\bDSP\b|SCRAP|WASTE|TRASH|DUMP|'
    r'FURNITURE|APPLIANCE|FOOD TRUCK|BAKERY|PRODUCE|\bHVAC\b|DRYWALL|FENCE|MOTORCYCLE|VEHICLE|MOBILE MECHANIC|REPAIR|'
    r'DRIVE ?AWAY|POWERSPORT|LOGGING|TIMBER|GRAVEL|\bSAND\b|SEPTIC|PROPANE|\bOIL\b|HOTEL|CARNIVAL|AMUSEMENT|DRILLING|'
    r'REDI ?MIX|READY ?MIX|GARAGE DOOR|OIL ?FIELD|CONTRACTING|CONTRACTORS?\b|CARPET|SWEEPING|SNOW|'
    r'CRANE|WELDING|ELECTRIC\b|NURSERY|TREE\b|TILE\b|FLOORING|BEVERAGE|BEER|DAIRY|MEATS?\b'
)
NAME_WORDS = [
    'EXPEDIT', 'COURIER', 'HOT SHOT', 'HOTSHOT', 'SPRINTER', 'CARGO VAN', 'AOG', 'AIR FREIGHT', 'AIR CARGO',
    'SAME DAY', 'SAMEDAY', 'RUSH', 'ON DEMAND', 'MESSENGER', 'TIME CRITICAL',
]
CENSUS_COLUMNS = (
    'dot_number,status_code,legal_name,dba_name,phone,email_address,power_units,total_drivers,mcs150_date,add_date,hm_ind,'
    'phy_street,phy_city,phy_state,phy_zip,safety_rating,owntract,trmtract,interstate_beyond_100_miles,crgo_genfreight,crgo_household,'
    'crgo_motoveh,crgo_drivetow,crgo_machlrg,crgo_garbage,crgo_cargoothr_desc,crgo_passengers,crgo_construct,crgo_livestock,'
    'crgo_mobilehome,crgo_metalsheet,crgo_bldgmat,crgo_logpole,crgo_coalcoke,crgo_grainfeed,crgo_liqgas,crgo_drybulk,'
    'crgo_waterwell,crgo_oilfield'
)
AUTHORITY_COLUMNS = 'docket_number,dot_number,legal_name,dba_name,bus_city,bus_state_code,bus_zip_code,bus_telno,min_cov_amount,bipd_file'
LIVE = "property_chk='Y' and (common_stat='A' or contract_stat='A') and bipd_file>='00300'"


def query(dataset, soql):
    for attempt in range(4):
        r = subprocess.run(
            ['curl', '-s', '-m', '55', '-G', f'https://data.transportation.gov/resource/{dataset}.json', '--data-urlencode', f'$query={soql}'],
            capture_output=True, text=True,
        )
        try:
            rows = json.loads(r.stdout)
            if isinstance(rows, list):
                return rows
        except ValueError:
            pass
        time.sleep(2 * (attempt + 1))
    raise SystemExit(f'The registry did not answer: {soql[:120]} … {r.stdout[:200]}')


def in_chunks(values, size, ask):
    chunks = [values[i:i + size] for i in range(0, len(values), size)]
    with futures.ThreadPoolExecutor(6) as pool:
        return [row for part in pool.map(ask, chunks) for row in part]


def quoted(values):
    return ','.join("'" + re.sub(r'[^0-9A-Z]', '', v) + "'" for v in values)


def census_of(dots):
    rows = in_chunks(dots, 350, lambda c: query(CENSUS, f'select {CENSUS_COLUMNS} where dot_number in ({quoted(c)}) limit 1000'))
    return {r['dot_number']: r for r in rows}


def miles(a, b, c, d):
    p = math.pi / 180
    h = math.sin((c - a) * p / 2) ** 2 + math.cos(a * p) * math.cos(c * p) * math.sin((d - b) * p / 2) ** 2
    return 3958.8 * 2 * math.asin(math.sqrt(h))


def near(lat, lon, points, radius):
    w = radius / (69 * max(0.2, math.cos(math.radians(lat))))
    return sum(1 for a, b in points if abs(a - lat) < radius / 69 and abs(b - lon) < w and miles(lat, lon, a, b) <= radius)


KEEP_CAPS = {'LLC', 'LP', 'LLP', 'PLLC', 'USA', 'US', 'AOG', 'NW', 'NE', 'SW', 'SE', 'NY', 'NJ', 'TX', 'II', 'III', 'IV'}


def nice_name(name):
    def word(w):
        bare = re.sub(r'[^A-Z0-9&]', '', w.upper())
        if bare in KEEP_CAPS or '&' in bare or re.search(r'\d', bare) or (len(bare) <= 4 and not re.search(r'[AEIOUY]', bare) and bare not in ('ST', 'MT', 'DR', 'MR', 'FT', 'JR', 'SR')):
            return w.upper()
        return '-'.join(p[:1].upper() + p[1:].lower() for p in w.split('-'))
    return ' '.join(word(w) for w in name.split())


def has(r, cargo):
    return r.get('crgo_' + cargo) == 'X'


def num(r, k):
    return int(float(r.get(k) or 0))


def street_of(r):
    street = re.sub(r'\b(STE|SUITE|UNIT|APT|#|BLDG|RM|ROOM|FL|FLOOR)\b.*|#.*', '', (r.get('phy_street') or '').upper())
    return re.sub(r'[^A-Z0-9]', '', street) + '|' + (r.get('phy_zip') or '')[:5]


def phone_of(r, a=None):
    return re.sub(r'\D', '', r.get('phone') or (a or {}).get('bus_telno') or '')[-10:]


def area_code_homes(rows, zips):
    """Where each area code is, read from the carriers themselves: the middle of everyone who has it."""
    at = collections.defaultdict(list)
    for r in rows:
        zip5, phone = (r.get('phy_zip') or '')[:5], phone_of(r)
        if zip5 in zips and len(phone) == 10: at[phone[:3]].append(zips[zip5])
    middle = lambda v: sorted(v)[len(v) // 2]
    return {code: (middle([p[0] for p in ps]), middle([p[1] for p in ps])) for code, ps in at.items() if len(ps) >= 8}


def judge(a, r, group, zips, why, drops, homes):
    """One carrier as a row, or None with the reason counted."""
    name = ' '.join((a.get('legal_name') or '', a.get('dba_name') or '', r.get('dba_name') or '')).upper()
    other = (r.get('crgo_cargoothr_desc') or '').upper()
    named = any(p.search(name) for p in (IS_AIR, IS_EXPEDITE, IS_COURIER, IS_HOT_SHOT, IS_VAN))
    units, tractors, updated = num(r, 'power_units'), num(r, 'owntract') + num(r, 'trmtract'), r.get('mcs150_date') or '0'
    phone = phone_of(r, a)
    zip5 = (r.get('phy_zip') or a.get('bus_zip_code') or '')[:5]
    home = homes.get(phone[:3])
    # Toll-free, or an area code too few carriers have to place, counts as local.
    local = phone[:3] in TOLL_FREE or not home or zip5 not in zips or miles(*zips[zip5], *home) <= LOCAL_PHONE_MI
    bulk = ('logpole', 'coalcoke', 'grainfeed', 'liqgas', 'drybulk', 'mobilehome', 'waterwell', 'oilfield')
    no = None
    if r['status_code'] != 'A': no = 'registration not active'
    elif updated < ('20240601' if group == 'small' else '20230101'): no = 'registration not updated lately'
    elif (r.get('phy_state') or '') not in STATES: no = 'not based in the US'
    elif r.get('safety_rating') == 'U': no = 'unsatisfactory safety rating'
    elif OTHER_TRADE.search(name) or 'AMAZON' in other: no = 'another trade by name'
    elif any(has(r, c) for c in ('passengers', 'garbage', 'livestock', 'drivetow')): no = 'people, trash, livestock or towing'
    elif not has(r, 'genfreight') and not named: no = 'does not haul general freight'
    elif has(r, 'household') and not named: no = 'household mover'
    elif tractors > {'name': 3, 'van': 0, 'small': min(5, units // 2)}[group]: no = 'tractor-trailers'
    elif has(r, 'motoveh') and (IS_HOT_SHOT.search(name) or not named): no = 'car hauler'
    elif units > (60 if named else 20): no = 'route delivery fleet'
    elif group == 'small' and any(has(r, c) for c in bulk): no = 'bulk, logs or oilfield'
    elif len(phone) != 10 or len(set(phone)) < 3: no = 'no usable phone'
    elif zip5 not in zips: no = 'ZIP not found'
    elif drops[street_of(r)] >= MAIL_DROP: no = 'mail-drop address'
    elif not local and (group == 'small' or units == 0): no = 'phone from far away, in a thin spot'
    if no:
        why[no] += 1
        return None

    if IS_AIR.search(name): kind = AIR
    elif IS_HOT_SHOT.search(name): kind = HOT_SHOT
    elif IS_EXPEDITE.search(name): kind = EXPEDITE
    elif IS_COURIER.search(name): kind = COURIER
    elif group == 'small': kind = SMALL
    elif IS_VAN.search(name): kind = VAN
    elif any(has(r, c) for c in ('machlrg', 'metalsheet', 'construct', 'bldgmat')): kind = HOT_SHOT
    elif IS_DELIVERY.search(name): kind = COURIER
    else: kind = VAN

    email = (r.get('email_address') or '').strip().lower()
    liability, years = int(a['bipd_file']) * 1000, max(0, int(time.strftime('%Y')) - int((r.get('add_date') or '2026')[:4]))
    own_domain = '@' in email and not re.search(r'@(gmail|yahoo|hotmail|outlook|aol|icloud|live|msn|ymail|proton)', email)
    score = (
        {AIR: 3, EXPEDITE: 2, COURIER: 1.5, VAN: 1}.get(kind, 0) + 1.5 * named + (1.5 if 2 <= units <= 15 else 0.5 if units > 15 else 0)
        + min(years, 6) * 0.35 + (1 if liability >= 1_000_000 else 0.5 if liability >= 750_000 else 0) + 0.7 * (updated >= '20260101')
        + 0.5 * (num(r, 'interstate_beyond_100_miles') > 0) + 0.6 * own_domain - (r.get('safety_rating') == 'C') - 1.5 * (not local)
        - 3 * (group == 'small' and tractors > 0)
    )
    lat, lon = zips[zip5]
    return dict(
        dot=r['dot_number'], mc=a['docket_number'], name=nice_name((r.get('legal_name') or a['legal_name']).strip()),
        aka=nice_name((r.get('dba_name') or '').strip()), kind=kind, phone=phone, email=email if '@' in email else '',
        city=(r.get('phy_city') or '').title(), state=r['phy_state'], lat=lat, lon=lon, trucks=units, drivers=num(r, 'total_drivers'),
        liability=liability, hazmat=r.get('hm_ind') == 'Y', updated=updated, score=round(score, 2), named=named, local=local,
        solid=units > 0 and updated >= '20250101',
        first=named and local and kind in (AIR, EXPEDITE, COURIER) and units >= 5 and years >= 2 and updated >= '20250101',
    )


def main():
    args = argparse.ArgumentParser()
    args.add_argument('--zips', required=True)
    zips = {k: tuple(v) for k, v in json.load(open(args.parse_args().zips)).items()}
    first_file = list(csv.DictReader(open(os.path.join(GROUND, 'onfly_ground_vans.csv'), encoding='utf-8-sig')))
    out_file = os.path.join(GROUND, 'us_vans.csv')
    listed = {r['dot_number'] for r in csv.DictReader(open(out_file, encoding='utf-8'))} if os.path.exists(out_file) else set()
    airports = [r for r in json.load(open(os.path.join(ROOT, 'src/data/airports_catalog.json'))) if r[4] and r[3] in STATES and r[0][0] in 'KP']

    # The carriers OnFly already had: still registered, and where.
    mine = [r['dot_number'].strip() for r in first_file]
    mine_now = census_of(mine)
    with open(os.path.join(GROUND, 'registry_check.csv'), 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f, lineterminator='\n')
        w.writerow(['dot_number', 'registered', 'lat', 'lon'])
        for dot in sorted(set(mine), key=int):
            r = mine_now.get(dot)
            at = zips.get((r or {}).get('phy_zip', '')[:5])
            w.writerow([dot, 'Unknown' if not r else 'Yes' if r['status_code'] == 'A' else 'No', *(at or ('', ''))])
    covered = [zips[r['phy_zip'][:5]] for r in mine_now.values() if r['status_code'] == 'A' and r.get('phy_zip', '')[:5] in zips]

    # Everybody insured as a van-only carrier, and everybody whose name says expedite or courier.
    by_name = ' or '.join(f"legal_name like '%{k}%' or dba_name like '%{k}%'" for k in NAME_WORDS)
    asks = {
        'van': f"select {AUTHORITY_COLUMNS} where {LIVE} and bus_ctry_code='US' and min_cov_amount='00300' order by docket_number limit 50000",
        'name': f"select {AUTHORITY_COLUMNS} where {LIVE} and bus_ctry_code='US' and min_cov_amount!='00300' and ({by_name}) order by docket_number limit 50000",
    }
    found = {k: query(AUTHORITY, v) for k, v in asks.items()}
    dot_of = lambda a: str(int(a.get('dot_number') or 0))
    census = census_of(sorted({dot_of(a) for rows in found.values() for a in rows} - {'0'}))
    homes = area_code_homes(census.values(), zips)
    drops = collections.Counter()
    for r in query(CENSUS, "select upper(phy_street) as phy_street, phy_zip, count(*) as n where status_code='A' group by phy_street, phy_zip having n >= 3 limit 50000"):
        if r.get('phy_street'): drops[street_of(r)] += int(r['n'])
    why, pool = collections.Counter(), {}
    for group, rows in found.items():
        for a in rows:
            r = census.get(dot_of(a))
            o = r and dot_of(a) not in mine_now and judge(a, r, group, zips, why, drops, homes)
            if o and (o['dot'] not in pool or pool[o['dot']]['score'] < o['score']):
                pool[o['dot']] = o

    order = lambda o: (o['dot'] not in listed, -o['score'], int(o['dot']))
    area, kept = collections.Counter(), {}
    for o in sorted((o for o in pool.values() if o['solid']), key=order):
        cell = (round(o['lat'] / 0.6), round(o['lon'] / 0.75))
        if o['dot'] in listed or area[cell] < MAX_PER_AREA or (o['named'] and o['kind'] in (AIR, EXPEDITE)):
            area[cell] += 1
            kept[o['dot']] = o
    points = covered + [(o['lat'], o['lon']) for o in kept.values()]
    for o in sorted((o for o in pool.values() if not o['solid']), key=order):
        if o['dot'] in listed or near(o['lat'], o['lon'], points, 60) < 12:
            kept[o['dot']] = o
            points.append((o['lat'], o['lon']))

    # Thin places: small trucks. A local company with a few tractor-trailers beside
    # its smaller trucks will do, after those with none.
    thin = [r for r in airports if near(r[5], r[6], points, NEARBY_MI) < WANTED_NEARBY]
    around = sorted(z for z, (la, lo) in zips.items() if any(abs(la - r[5]) < 1.1 and miles(la, lo, r[5], r[6]) <= NEARBY_MI for r in thin))
    small = in_chunks(around, 250, lambda c: query(CENSUS, (
        f"select {CENSUS_COLUMNS} where status_code='A' and crgo_genfreight='X' and carrier_operation='A' "
        f"and mcs150_date>='20240601' and classdef like '%AUTHORIZED FOR HIRE%' and phy_zip in ({quoted(c)}) limit 5000")))
    small = {r['dot_number']: r for r in small}
    homes = area_code_homes([*small.values(), *census.values()], zips)  # many more to go by
    live = in_chunks(sorted(small), 300, lambda c: query(AUTHORITY, f"select {AUTHORITY_COLUMNS} where {LIVE} and dot_number in ({quoted([x.zfill(8) for x in c])}) limit 5000"))
    trucks = {}
    for a in live:
        if dot_of(a) in kept or dot_of(a) in mine_now: continue
        o = judge(a, small[dot_of(a)], 'small', zips, why, drops, homes)
        if o and o['trucks'] > 0: trucks[o['dot']] = o
    for o in trucks.values():
        if o['dot'] in listed: kept[o['dot']] = o; points.append((o['lat'], o['lon']))
    for r in sorted(thin, key=lambda r: r[0]):
        short = WANTED_NEARBY - near(r[5], r[6], points, NEARBY_MI)
        close = sorted((o for o in trucks.values() if o['dot'] not in kept and miles(r[5], r[6], o['lat'], o['lon']) <= NEARBY_MI), key=lambda o: (-o['score'], int(o['dot'])))
        for o in close[:max(0, short)]:
            kept[o['dot']] = o
            points.append((o['lat'], o['lon']))

    with open(out_file, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f, lineterminator='\n')
        w.writerow('carrier,also_known_as,type,phone,email,city,state,nearest_airport,miles_away,trucks,drivers,liability_on_file,mc_number,dot_number,hazmat,fmcsa_updated,good_first_call,lat,lon'.split(','))
        for o in sorted(kept.values(), key=lambda o: int(o['dot'])):
            d, icao = min((miles(o['lat'], o['lon'], r[5], r[6]), r[0]) for r in airports)
            p, u = o['phone'], o['updated']
            w.writerow([o['name'], '' if o['aka'].lower() == o['name'].lower() else o['aka'], o['kind'], f'({p[:3]}) {p[3:6]}-{p[6:]}', o['email'], o['city'], o['state'], icao, round(d),
                        o['trucks'] or '', o['drivers'] or '', f"${o['liability']:,}", o['mc'], o['dot'], 'Yes' if o['hazmat'] else 'No', f'{u[:4]}-{u[4:6]}-{u[6:]}', 'Yes' if o['first'] else '', round(o['lat'], 3), round(o['lon'], 3)])

    print(f'{len(kept)} carriers written. Left out:', dict(why.most_common()))
    print('By kind:', dict(collections.Counter(o['kind'] for o in kept.values()).most_common()), '· good first calls:', sum(o['first'] for o in kept.values()))
    print('Phone from far away, kept but lower:', sum(not o['local'] for o in kept.values()), '· busiest mail drops:', drops.most_common(5))
    print('By state:', dict(sorted(collections.Counter(o['state'] for o in kept.values()).items())))
    for label, group in (('Lower 48', [r for r in airports if r[3] not in ('AK', 'HI')]), ('Alaska and Hawaii', [r for r in airports if r[3] in ('AK', 'HI')])):
        before = [near(r[5], r[6], covered, NEARBY_MI) for r in group]
        now = [(near(r[5], r[6], points, NEARBY_MI), r) for r in group]
        print(f'{label}: {len(group)} airports. With someone within {NEARBY_MI} miles: {sum(n > 0 for n in before)} before, {sum(n > 0 for n, _ in now)} now.')
        if label == 'Lower 48': print('  Still nobody:', ', '.join(f'{r[0]} {r[2]} {r[3]}' for n, r in now if not n))


if __name__ == '__main__':
    main()
