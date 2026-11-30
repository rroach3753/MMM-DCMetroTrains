const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { parseRailGtfs, getStationLineSchedules, feedCoversDate } = require("../lib/gtfs");

const fixtures = path.join(__dirname, "fixtures");
const regularFeed = parseRailGtfs(fs.readFileSync(path.join(fixtures, "wmata-rail-gtfs.zip")));
const datesOnlyFeed = parseRailGtfs(fs.readFileSync(path.join(fixtures, "wmata-rail-gtfs-dates-only.zip")));
const monday = Date.parse("2026-11-30T15:00:00Z");

test("GTFS schedules are per station code, line, and direction using boardable departures", async () => {
  const feed = await regularFeed;
  assert.deepEqual(getStationLineSchedules(feed, "A01", monday), [
    {
      line: "RD", directionKey: "direction-0", direction: "Toward Glenmont", serviceDay: "Monday",
      first: "5:28 AM", last: "12:10 AM Tuesday", incomplete: false
    },
    {
      line: "RD", directionKey: "direction-1", direction: "Toward Shady Grove", serviceDay: "Monday",
      first: "5:35 AM", last: "12:20 AM Tuesday", incomplete: false
    }
  ]);
  assert.deepEqual(getStationLineSchedules(feed, "C01", monday), [
    {
      line: "BL", directionKey: "direction-0", direction: "Toward Franconia-Springfield", serviceDay: "Monday",
      first: "5:21 AM", last: "11:51 PM", incomplete: false
    },
    {
      line: "OR", directionKey: "direction-0", direction: "Toward New Carrollton", serviceDay: "Monday",
      first: "5:26 AM", last: "12:10 AM Tuesday", incomplete: false
    },
    {
      line: "SV", directionKey: "direction-0", direction: "Toward Ashburn", serviceDay: "Monday",
      first: "5:29 AM", last: "12:08 AM Tuesday", incomplete: false
    }
  ]);
  assert.deepEqual(getStationLineSchedules(feed, "A15", monday), [
    {
      line: "RD", directionKey: "direction-0", direction: "Toward Glenmont", serviceDay: "Monday",
      first: "5:00 AM", last: "11:31 PM", incomplete: false
    }
  ]);
});

test("calendar exceptions replace weekday service and missing departures are partial", async () => {
  const feed = await regularFeed;
  const tuesday = Date.parse("2026-12-01T15:00:00Z");
  const wednesday = Date.parse("2026-12-02T15:00:00Z");
  assert.equal(getStationLineSchedules(feed, "A01", monday)[0].first, "5:28 AM");
  assert.equal(getStationLineSchedules(feed, "A01", tuesday)[0].first, "6:00 AM");
  assert.equal(getStationLineSchedules(feed, "A01", wednesday)[0].incomplete, true);
});

test("date-only GTFS calendars provide service without calendar.txt", async () => {
  const feed = await datesOnlyFeed;
  assert.equal(getStationLineSchedules(feed, "A01", monday)[0].first, "5:28 AM");
  assert.deepEqual(getStationLineSchedules(feed, "A01", Date.parse("2026-12-01T15:00:00Z")), []);
});

test("each line and direction switches service days after its final overnight departure", async () => {
  const feed = await regularFeed;
  const mondayOvernight = Date.parse("2026-12-01T05:15:00Z");
  assert.deepEqual(getStationLineSchedules(feed, "A01", mondayOvernight).map(({ direction, serviceDay }) =>
    [direction, serviceDay]), [
    ["Toward Glenmont", "Tuesday"],
    ["Toward Shady Grove", "Monday"]
  ]);
  const overnight = Date.parse("2026-12-05T06:45:00Z");
  assert.deepEqual(getStationLineSchedules(feed, "C01", overnight).map(({ line, serviceDay, first }) =>
    [line, serviceDay, first]), [
    ["BL", "Saturday", "7:15 AM"],
    ["OR", "Friday", "5:27 AM"],
    ["SV", "Saturday", "7:45 AM"]
  ]);
  assert.equal(getStationLineSchedules(feed, "A01", overnight)[0].last, "2:10 AM Saturday");
  assert.equal(getStationLineSchedules(feed, "A01", Date.parse("2026-12-05T07:10:00Z"))[0].serviceDay, "Friday");
  assert.equal(getStationLineSchedules(feed, "A01", Date.parse("2026-12-05T07:11:00Z"))[0].serviceDay, "Saturday");
});

test("unknown stations, expired feeds, and invalid ZIP files are not treated as schedules", async () => {
  const feed = await regularFeed;
  assert.equal(getStationLineSchedules(feed, "Z99", monday), null);
  const expired = Date.parse("2027-01-01T05:00:00Z");
  assert.equal(feedCoversDate(feed, expired), false);
  assert.equal(getStationLineSchedules(feed, "A01", expired), null);
  await assert.rejects(parseRailGtfs(Buffer.from("not a ZIP archive")));
});

test("an unrecognized boardable platform rejects the feed rather than omitting departures", async () => {
  const zip = fs.readFileSync(path.join(fixtures, "wmata-rail-gtfs-unmapped.zip"));
  await assert.rejects(parseRailGtfs(zip), /Unrecognized WMATA rail platform: PL_A01_C/);
});

test("a missing direction ID rejects the feed instead of guessing from the headsign", async () => {
  const zip = fs.readFileSync(path.join(fixtures, "wmata-rail-gtfs-no-direction.zip"));
  await assert.rejects(parseRailGtfs(zip), /Missing or invalid GTFS direction ID/);
});
