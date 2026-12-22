/**
 * Fills TGL Season 3 match winners into the bet tracker from tglgolf.com.
 *
 * Runs on Netlify every morning (see `config.schedule` at the bottom). It only
 * fills a match that has no winner recorded yet, so anything Rudy or Jacki
 * entered in the app is never overwritten. Which team won is all it records:
 * the draft and the neutral-match side picks stay manual.
 *
 * Run it by hand with:  node netlify/functions/sync-results.mjs --dry-run
 */

const SCHEDULE = (season) => `https://tglgolf.com/schedule?seasonYear=${season}`;
const RESULTS = "https://tgl-tracker-default-rtdb.firebaseio.com/tgl3/results";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
const SEASON = "2027";

const TEAM = { ATL: "Atlanta", BOS: "Boston", JUP: "Jupiter", LA: "LA",
               DET: "Motor City", NY: "New York", BAY: "The Bay" };

// Regular season: the app's match id for each date + pair of teams.
const REGULAR = [
  ["2026-12-27", ["Boston", "Motor City"], "dec27a"],
  ["2026-12-27", ["Jupiter", "LA"], "dec27b"],
  ["2027-01-03", ["The Bay", "New York"], "jan3"],
  ["2027-01-05", ["Atlanta", "The Bay"], "jan5"],
  ["2027-01-09", ["New York", "Atlanta"], "jan9"],
  ["2027-01-10", ["Motor City", "Jupiter"], "jan10"],
  ["2027-01-12", ["Jupiter", "Boston"], "jan12"],
  ["2027-01-17", ["The Bay", "Motor City"], "jan17a"],
  ["2027-01-17", ["LA", "New York"], "jan17b"],
  ["2027-01-31", ["Atlanta", "Boston"], "jan31"],
  ["2027-02-09", ["New York", "Jupiter"], "feb9"],
  ["2027-02-22", ["Motor City", "LA"], "feb22"],
  ["2027-02-23", ["Boston", "The Bay"], "feb23a"],
  ["2027-02-23", ["LA", "Atlanta"], "feb23b"],
];

// Playoffs: the teams aren't known until seeding, so these are filled only once
// the app has both teams recorded. The two finals matches that share a date also
// share their teams, so same-date ids are paired to matches in start-time order.
const PLAYOFFS = [
  ["playin", "2027-03-01"], ["semi1", "2027-03-16"], ["semi2", "2027-03-16"],
  ["finals1", "2027-03-22"], ["finals2", "2027-03-23"], ["finals3", "2027-03-23"],
];

const key = (date, teams) => `${date}|${[...teams].sort().join("|")}`;
const REGULAR_BY_KEY = new Map(REGULAR.map(([d, t, id]) => [key(d, t), id]));

/** Every match on the season's schedule page, with its winner once it's final. */
async function fetchMatches(season) {
  const res = await fetch(SCHEDULE(season), { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`Schedule page returned ${res.status}`);
  const page = await res.text();

  const matches = [];
  // startTime is null until a tee time is announced, so a match can have a date only.
  const re = /"startTime":(?:"([^"]+)"|null),"startDate":"(\d{4}-\d{2}-\d{2})"[\s\S]*?"teams":\[([\s\S]*?)\]/g;
  for (const [, start, date, blob] of page.matchAll(re)) {
    const sides = [...blob.matchAll(/"teamCode":"([A-Z]+)","score":(\d+|null)/g)]
      .map(([, code, score]) => [TEAM[code], score === "null" ? null : Number(score)]);
    if (sides.length !== 2 || sides.some(([t]) => !t)) continue;
    const [[t1, s1], [t2, s2]] = sides;
    const winner = s1 === null || s2 === null || s1 === s2 ? null : (s1 > s2 ? t1 : t2);
    matches.push({ start: start || "", date, teams: [t1, t2],
                   label: `${t1} ${s1} - ${s2} ${t2}`, winner });
  }
  matches.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  return matches;
}

async function readTracker() {
  const res = await fetch(`${RESULTS}.json`);
  if (!res.ok) throw new Error(`Tracker read returned ${res.status}`);
  return (await res.json()) || {};
}

async function writeWinner(matchId, winner) {
  const res = await fetch(`${RESULTS}/${matchId}.json`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ winner }),
  });
  if (!res.ok) throw new Error(`Writing ${matchId} returned ${res.status}`);
}

export async function sync({ dryRun = false, season = SEASON } = {}) {
  const matches = await fetchMatches(season);
  if (!matches.length) throw new Error("No matches found on the schedule page — its format may have changed.");
  const played = matches.filter((m) => m.winner);
  const state = await readTracker();

  const todo = [];
  for (const m of played) {
    const id = REGULAR_BY_KEY.get(key(m.date, m.teams));
    if (id && !state[id]?.winner) todo.push([id, m]);
  }

  const used = new Set(todo.map(([, m]) => m));
  for (const [id, date] of PLAYOFFS) {
    const recorded = state[id]?.teams;
    if (state[id]?.winner || recorded?.length !== 2) continue;
    const want = key(date, recorded);
    const match = played.find((m) => !used.has(m) && key(m.date, m.teams) === want);
    if (match) { todo.push([id, match]); used.add(match); }
  }

  if (!dryRun) for (const [id, m] of todo) await writeWinner(id, m.winner);

  return {
    season, scheduled: matches.length, final: played.length, dryRun,
    recorded: todo.map(([id, m]) => ({ match: id, date: m.date, score: m.label, winner: m.winner })),
  };
}

export default async () => {
  try {
    const summary = await sync();
    console.log(`${summary.final} of ${summary.scheduled} matches final, ${summary.recorded.length} recorded.`);
    for (const r of summary.recorded) console.log(`  ${r.match} ${r.date} ${r.score} -> ${r.winner}`);
    return Response.json(summary);
  } catch (err) {
    // Never guess a result: if the page or the database can't be read, do nothing.
    console.error("Sync failed, nothing written:", err.message);
    return Response.json({ error: err.message }, { status: 500 });
  }
};

export const config = { schedule: "0 12 * * *" }; // 6am CST / 7am CDT

// Running the file directly prints what it would do.
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  const dryRun = process.argv.includes("--dry-run");
  const seasonArg = process.argv.indexOf("--season");
  const summary = await sync({ dryRun, season: seasonArg > -1 ? process.argv[seasonArg + 1] : SEASON });
  console.log(JSON.stringify(summary, null, 2));
}
