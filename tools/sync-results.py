#!/usr/bin/env python3
"""Fill TGL Season 3 match winners into the bet tracker from tglgolf.com.

Only fills a match that has no winner recorded yet, so anything entered by hand
in the app is never overwritten. Neutral-match team assignments and the draft
stay manual; this just records which team won.

    python3 sync-results.py            # fetch, compare, write
    python3 sync-results.py --dry-run  # show what it would write
    python3 sync-results.py --season 2026 --dry-run   # replay last season
"""
import argparse, json, re, sys, urllib.error, urllib.request

SCHEDULE = "https://tglgolf.com/schedule?seasonYear={season}"
RESULTS = "https://tgl-tracker-default-rtdb.firebaseio.com/tgl3/results"
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"

TEAM = {"ATL": "Atlanta", "BOS": "Boston", "JUP": "Jupiter", "LA": "LA",
        "DET": "Motor City", "NY": "New York", "BAY": "The Bay"}

# Regular season: the app's match id for each (ET date, pair of teams).
REGULAR = {
    ("2026-12-27", frozenset({"Boston", "Motor City"})): "dec27a",
    ("2026-12-27", frozenset({"Jupiter", "LA"})):        "dec27b",
    ("2027-01-03", frozenset({"The Bay", "New York"})):  "jan3",
    ("2027-01-05", frozenset({"Atlanta", "The Bay"})):   "jan5",
    ("2027-01-09", frozenset({"New York", "Atlanta"})):  "jan9",
    ("2027-01-10", frozenset({"Motor City", "Jupiter"})): "jan10",
    ("2027-01-12", frozenset({"Jupiter", "Boston"})):    "jan12",
    ("2027-01-17", frozenset({"The Bay", "Motor City"})): "jan17a",
    ("2027-01-17", frozenset({"LA", "New York"})):       "jan17b",
    ("2027-01-31", frozenset({"Atlanta", "Boston"})):    "jan31",
    ("2027-02-09", frozenset({"New York", "Jupiter"})):  "feb9",
    ("2027-02-22", frozenset({"Motor City", "LA"})):     "feb22",
    ("2027-02-23", frozenset({"Boston", "The Bay"})):    "feb23a",
    ("2027-02-23", frozenset({"LA", "Atlanta"})):        "feb23b",
}

# Playoffs: the teams aren't known until seeding, so these are only filled in
# once the app has both teams recorded. Two finals matches share a date and the
# same teams, so same-date ids are paired to matches in start-time order.
PLAYOFF_DATES = [("playin", "2027-03-01"), ("semi1", "2027-03-16"), ("semi2", "2027-03-16"),
                 ("finals1", "2027-03-22"), ("finals2", "2027-03-23"), ("finals3", "2027-03-23")]


def fetch_matches(season):
    """Every match on the season's schedule page, with its winner if it's final."""
    req = urllib.request.Request(SCHEDULE.format(season=season), headers={"User-Agent": UA})
    page = urllib.request.urlopen(req, timeout=60).read().decode("utf-8", "replace")
    matches = []
    # startTime is null until a tee time is announced, so a match can have a date only.
    for m in re.finditer(r'"startTime":(?:"([^"]+)"|null),"startDate":"(\d{4}-\d{2}-\d{2})".*?"teams":\[(.*?)\]', page):
        start, date, blob = m.groups()
        sides = [(TEAM.get(c), None if s == "null" else int(s))
                 for c, s in re.findall(r'"teamCode":"([A-Z]+)","score":(\d+|null)', blob)]
        if len(sides) != 2 or any(t is None for t, _ in sides):
            continue
        (t1, s1), (t2, s2) = sides
        winner = None if s1 is None or s2 is None or s1 == s2 else (t1 if s1 > s2 else t2)
        matches.append({"start": start or "", "date": date, "teams": frozenset({t1, t2}),
                        "label": f"{t1} {s1} - {s2} {t2}", "winner": winner})
    matches.sort(key=lambda x: (x["date"], x["start"]))
    return matches


def get_json(url):
    with urllib.request.urlopen(url, timeout=30) as r:
        return json.loads(r.read().decode()) or {}


def patch_winner(match_id, winner):
    req = urllib.request.Request(f"{RESULTS}/{match_id}.json",
                                 data=json.dumps({"winner": winner}).encode(),
                                 headers={"Content-Type": "application/json"}, method="PATCH")
    urllib.request.urlopen(req, timeout=30).read()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--season", default="2027")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--state", help="read tracker state from this JSON file instead of Firebase")
    args = ap.parse_args()

    matches = fetch_matches(args.season)
    if not matches:
        sys.exit("No matches found on the schedule page — its format may have changed.")
    played = [m for m in matches if m["winner"]]
    state = json.load(open(args.state)) if args.state else get_json(f"{RESULTS}.json")

    todo = []
    for m in played:
        mid = REGULAR.get((m["date"], m["teams"]))
        if mid and not (state.get(mid) or {}).get("winner"):
            todo.append((mid, m))

    used = {id(m) for _, m in todo}
    for mid, date in PLAYOFF_DATES:
        entry = state.get(mid) or {}
        recorded = entry.get("teams")
        if entry.get("winner") or not recorded or len(recorded) != 2:
            continue
        for m in played:
            if m["date"] == date and m["teams"] == frozenset(recorded) and id(m) not in used:
                todo.append((mid, m))
                used.add(id(m))
                break

    print(f"{len(matches)} matches on the {args.season} schedule, {len(played)} final, "
          f"{len(todo)} to record.")
    for mid, m in todo:
        print(f"  {mid:8} {m['date']}  {m['label']}  -> {m['winner']}")
        if not args.dry_run:
            patch_winner(mid, m["winner"])
    if todo and not args.dry_run:
        print("Written to the tracker.")


if __name__ == "__main__":
    main()
