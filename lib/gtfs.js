const https = require("node:https");
const { Writable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const yauzl = require("yauzl");
const { parse } = require("csv-parse");

const GTFS_URL = "https://api.wmata.com/gtfs/rail-gtfs-static.zip";
const MAX_DOWNLOAD_BYTES = 32 * 1024 * 1024;
const MAX_ENTRY_BYTES = 128 * 1024 * 1024;
const MAX_TOTAL_BYTES = 192 * 1024 * 1024;
const MAX_ENTRIES = 1000;
const LINE_CODES = {
  RED: "RD",
  ORANGE: "OR",
  SILVER: "SV",
  BLUE: "BL",
  YELLOW: "YL",
  GREEN: "GR"
};
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const REQUIRED_FILES = ["stops.txt", "routes.txt", "trips.txt", "stop_times.txt"];
const OPTIONAL_FILES = ["calendar.txt", "calendar_dates.txt", "feed_info.txt"];

function downloadRailGtfs(apiKey) {
  return new Promise((resolve, reject) => {
    const request = https.get(GTFS_URL, { headers: { api_key: apiKey } }, (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`WMATA GTFS returned HTTP ${response.statusCode}`));
        return;
      }

      const length = Number(response.headers["content-length"]);
      if (Number.isFinite(length) && length > MAX_DOWNLOAD_BYTES) {
        response.destroy();
        reject(new Error("WMATA GTFS download exceeds the size limit"));
        return;
      }

      const chunks = [];
      let total = 0;
      let limitExceeded = false;
      response.on("data", (chunk) => {
        total += chunk.length;
        if (total > MAX_DOWNLOAD_BYTES) {
          limitExceeded = true;
          request.destroy(new Error("WMATA GTFS download exceeds the size limit"));
        } else {
          chunks.push(chunk);
        }
      });
      response.on("end", () => {
        if (!limitExceeded) resolve(Buffer.concat(chunks, total));
      });
      response.on("aborted", () => reject(new Error("WMATA GTFS download was interrupted")));
      response.on("error", reject);
    });

    request.setTimeout(30000, () => request.destroy(new Error("WMATA GTFS request timed out")));
    request.on("error", reject);
  });
}

async function readCsv(zip, entry, requiredColumns, consume) {
  let headerSeen = false;
  const parser = parse({
    bom: true,
    skip_empty_lines: true,
    max_record_size: 262144,
    columns(headers) {
      headerSeen = true;
      const missing = requiredColumns.filter((column) => !headers.includes(column));
      if (missing.length) {
        throw new Error(`${entry.fileName} is missing columns: ${missing.join(", ")}`);
      }
      return headers;
    }
  });
  const sink = new Writable({
    objectMode: true,
    write(row, _encoding, callback) {
      try {
        consume(row);
        callback();
      } catch (error) {
        callback(error);
      }
    }
  });
  await pipeline(await zip.openReadStreamPromise(entry), parser, sink);
  if (!headerSeen) {
    throw new Error(`${entry.fileName} is empty`);
  }
}

function parseDate(value, label) {
  if (!/^\d{8}$/.test(value || "")) {
    throw new Error(`Invalid GTFS ${label}`);
  }
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(4, 6));
  const day = Number(value.slice(6, 8));
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error(`Invalid GTFS ${label}`);
  }
  return value;
}

function parseDeparture(value) {
  const match = /^(\d{1,3}):([0-5]\d):([0-5]\d)$/.exec(value || "");
  if (!match || Number(match[1]) > 167) {
    return null;
  }
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

async function parseRailGtfs(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length > MAX_DOWNLOAD_BYTES) {
    throw new Error("Invalid or oversized WMATA GTFS archive");
  }
  const zip = await yauzl.fromBufferPromise(buffer, {
    lazyEntries: true,
    autoClose: false,
    strictFileNames: true
  });
  try {
    const files = new Map();
    let totalSize = 0;
    let entryCount = 0;
    for await (const entry of zip.eachEntry()) {
      entryCount++;
      if (entryCount > MAX_ENTRIES) {
        throw new Error("WMATA GTFS archive contains too many entries");
      }
      if (![...REQUIRED_FILES, ...OPTIONAL_FILES].includes(entry.fileName)) {
        continue;
      }
      if (files.has(entry.fileName)) {
        throw new Error(`Duplicate GTFS file: ${entry.fileName}`);
      }
      totalSize += entry.uncompressedSize;
      if (entry.uncompressedSize > MAX_ENTRY_BYTES || totalSize > MAX_TOTAL_BYTES) {
        throw new Error("WMATA GTFS archive exceeds the uncompressed size limit");
      }
      files.set(entry.fileName, entry);
    }
    for (const name of REQUIRED_FILES) {
      if (!files.has(name)) throw new Error(`Missing GTFS file: ${name}`);
    }
    if (!files.has("calendar.txt") && !files.has("calendar_dates.txt")) {
      throw new Error("WMATA GTFS has no service calendar");
    }

    const stops = new Map();
    const stopIds = new Set();
    const stationCodes = new Set();
    await readCsv(zip, files.get("stops.txt"), ["stop_id"], (row) => {
      if (!row.stop_id || stopIds.has(row.stop_id)) throw new Error("Invalid or duplicate GTFS stop ID");
      stopIds.add(row.stop_id);
      if (row.location_type && row.location_type !== "0") return;
      const match = /^PF_([A-Z]\d{2})_/.exec(row.stop_id);
      if (!match) return;
      const code = match[1];
      if (row.parent_station && /^STN_/.test(row.parent_station) &&
          !row.parent_station.slice(4).split("_").includes(code)) {
        throw new Error(`GTFS platform ${row.stop_id} does not match its parent station`);
      }
      stops.set(row.stop_id, code);
      stationCodes.add(code);
    });
    if (!stops.size) throw new Error("WMATA GTFS contains no recognized station platforms");

    const routes = new Map();
    const routeIds = new Set();
    await readCsv(zip, files.get("routes.txt"), ["route_id", "route_type"], (row) => {
      if (!row.route_id || routeIds.has(row.route_id) || !/^\d+$/.test(row.route_type)) {
        throw new Error("Invalid or duplicate GTFS route");
      }
      routeIds.add(row.route_id);
      if (row.route_type !== "1") return;
      const line = LINE_CODES[String(row.route_id).toUpperCase()] ||
        LINE_CODES[String(row.route_long_name || "").toUpperCase()];
      if (!line) throw new Error(`Unrecognized WMATA rail route: ${row.route_id}`);
      routes.set(row.route_id, line);
    });
    if (!routes.size) throw new Error("WMATA GTFS contains no recognized rail routes");

    const calendars = [];
    const exceptions = new Map();
    const serviceIds = new Set();
    const coverageDates = [];
    if (files.has("calendar.txt")) {
      await readCsv(zip, files.get("calendar.txt"), ["service_id", "start_date", "end_date", ...DAYS.map((day) => day.toLowerCase())], (row) => {
        if (!row.service_id) throw new Error("GTFS calendar is missing a service ID");
        const start = parseDate(row.start_date, "calendar start date");
        const end = parseDate(row.end_date, "calendar end date");
        if (start > end || DAYS.some((day) => !["0", "1"].includes(row[day.toLowerCase()]))) {
          throw new Error(`Invalid GTFS calendar for service ${row.service_id}`);
        }
        calendars.push({ serviceId: row.service_id, start, end, weekdays: DAYS.map((day) => row[day.toLowerCase()] === "1") });
        serviceIds.add(row.service_id);
        coverageDates.push(start, end);
      });
    }
    if (files.has("calendar_dates.txt")) {
      await readCsv(zip, files.get("calendar_dates.txt"), ["service_id", "date", "exception_type"], (row) => {
        if (!row.service_id || !["1", "2"].includes(row.exception_type)) {
          throw new Error("Invalid GTFS calendar exception");
        }
        const date = parseDate(row.date, "exception date");
        if (!exceptions.has(date)) exceptions.set(date, new Map());
        const changes = exceptions.get(date);
        if (changes.has(row.service_id)) throw new Error(`Duplicate GTFS calendar exception for ${row.service_id}`);
        changes.set(row.service_id, row.exception_type);
        serviceIds.add(row.service_id);
        coverageDates.push(date);
      });
    }
    if (!serviceIds.size) throw new Error("WMATA GTFS has an empty service calendar");

    let feedStart = null;
    let feedEnd = null;
    if (files.has("feed_info.txt")) {
      await readCsv(zip, files.get("feed_info.txt"), [], (row) => {
        if (row.feed_start_date) feedStart = parseDate(row.feed_start_date, "feed start date");
        if (row.feed_end_date) feedEnd = parseDate(row.feed_end_date, "feed end date");
      });
    }
    coverageDates.sort();
    const startDate = feedStart || coverageDates[0];
    const endDate = feedEnd || coverageDates.at(-1);
    if (!startDate || !endDate || startDate > endDate) {
      throw new Error("WMATA GTFS has an invalid coverage period");
    }

    const trips = new Map();
    const tripIds = new Set();
    await readCsv(zip, files.get("trips.txt"), ["route_id", "service_id", "trip_id"], (row) => {
      if (!row.trip_id || tripIds.has(row.trip_id) || !routeIds.has(row.route_id)) {
        throw new Error("Invalid or duplicate GTFS trip");
      }
      tripIds.add(row.trip_id);
      if (!routes.has(row.route_id)) return;
      if (!serviceIds.has(row.service_id)) throw new Error("GTFS rail trip has an unknown service ID");
      if (!["0", "1"].includes(row.direction_id)) {
        throw new Error(`Missing or invalid GTFS direction ID for trip ${row.trip_id}`);
      }
      const directionId = row.direction_id;
      const headsign = String(row.trip_headsign || "").replace(/\s+/g, " ").trim();
      trips.set(row.trip_id, {
        line: routes.get(row.route_id),
        serviceId: row.service_id,
        directionKey: `direction-${directionId}`,
        directionId,
        headsign,
        lastSequence: -1
      });
    });
    if (!trips.size) throw new Error("WMATA GTFS contains no rail trips");

    const stopTimes = files.get("stop_times.txt");
    const stopColumns = ["trip_id", "stop_id", "stop_sequence", "departure_time"];
    let stopCount = 0;
    const getSequence = (row) => {
      if (!/^\d+$/.test(row.stop_sequence || "")) throw new Error("Invalid GTFS stop sequence");
      const sequence = Number(row.stop_sequence);
      if (!Number.isSafeInteger(sequence)) throw new Error("Invalid GTFS stop sequence");
      return sequence;
    };
    await readCsv(zip, stopTimes, stopColumns, (row) => {
      if (!tripIds.has(row.trip_id) || !stopIds.has(row.stop_id)) {
        throw new Error("GTFS stop time references an unknown trip or stop");
      }
      const trip = trips.get(row.trip_id);
      if (!trip) return;
      trip.lastSequence = Math.max(trip.lastSequence, getSequence(row));
      stopCount++;
    });
    if (!stopCount) throw new Error("WMATA GTFS contains no rail stop times");

    const schedules = new Map();
    let invalidTimes = 0;
    await readCsv(zip, stopTimes, stopColumns, (row) => {
      const trip = trips.get(row.trip_id);
      const code = stops.get(row.stop_id);
      if (!trip || row.pickup_type === "1") return;
      if (getSequence(row) >= trip.lastSequence) return;
      if (!code) throw new Error(`Unrecognized WMATA rail platform: ${row.stop_id}`);
      if (row.pickup_type && !["0", "2", "3"].includes(row.pickup_type)) {
        throw new Error("Invalid GTFS pickup type");
      }
      if (!schedules.has(code)) schedules.set(code, new Map());
      const station = schedules.get(code);
      if (!station.has(trip.line)) station.set(trip.line, new Map());
      const line = station.get(trip.line);
      if (!line.has(trip.directionKey)) line.set(trip.directionKey, new Map());
      const direction = line.get(trip.directionKey);
      if (!direction.has(trip.serviceId)) {
        direction.set(trip.serviceId, {
          first: null, last: null, incomplete: false, directionId: trip.directionId, headsigns: new Map()
        });
      }
      const service = direction.get(trip.serviceId);
      if (trip.headsign) {
        service.headsigns.set(trip.headsign, (service.headsigns.get(trip.headsign) || 0) + 1);
      }
      const time = parseDeparture(row.departure_time);
      if (time === null) {
        service.incomplete = true;
        invalidTimes++;
        return;
      }
      service.first = service.first === null ? time : Math.min(service.first, time);
      service.last = service.last === null ? time : Math.max(service.last, time);
    });
    if (invalidTimes) {
      console.warn(`[MMM-DCMetroTrains] GTFS has ${invalidTimes} missing or invalid scheduled departures; affected lines are partial.`);
    }
    return { stationCodes, calendars, exceptions, schedules, startDate, endDate };
  } finally {
    zip.close();
  }
}

function getLocalServiceDate(now) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(new Date(now));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const date = new Date(Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day)));
  return {
    date,
    seconds: Number(values.hour) * 3600 + Number(values.minute) * 60 + Number(values.second)
  };
}

function dateKey(date) {
  return date.toISOString().slice(0, 10).replace(/-/g, "");
}

function feedCoversDate(feed, now = Date.now()) {
  if (!feed) return false;
  const date = dateKey(getLocalServiceDate(now).date);
  return date >= feed.startDate && date <= feed.endDate;
}

function getActiveServices(feed, date) {
  const key = dateKey(date);
  if (key < feed.startDate || key > feed.endDate) return null;
  const active = new Set(feed.calendars
    .filter((entry) => entry.start <= key && entry.end >= key && entry.weekdays[date.getUTCDay()])
    .map((entry) => entry.serviceId));
  const changes = feed.exceptions.get(key);
  if (changes) {
    for (const [serviceId, type] of changes) {
      if (type === "1") active.add(serviceId);
      else active.delete(serviceId);
    }
  }
  return active;
}

function formatTime(seconds, serviceDate, includeDay) {
  const daysLater = Math.floor(seconds / 86400);
  const hour = Math.floor(seconds / 3600) % 24;
  const minute = Math.floor(seconds / 60) % 60;
  const second = seconds % 60;
  const suffix = second ? `:${String(second).padStart(2, "0")}` : "";
  const weekday = DAYS[(serviceDate.getUTCDay() + daysLater) % 7];
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")}${suffix} ${hour < 12 ? "AM" : "PM"}${includeDay && daysLater ? ` ${weekday}` : ""}`;
}

function summarizeLineServices(services, active) {
  if (!active) return null;
  let first = null;
  let last = null;
  let incomplete = false;
  let directionId = "";
  const headsigns = new Map();
  for (const serviceId of active) {
    const entry = services.get(serviceId);
    if (!entry) continue;
    if (entry.first !== null) first = first === null ? entry.first : Math.min(first, entry.first);
    if (entry.last !== null) last = last === null ? entry.last : Math.max(last, entry.last);
    incomplete ||= entry.incomplete;
    directionId ||= entry.directionId;
    for (const [headsign, count] of entry.headsigns) {
      headsigns.set(headsign, (headsigns.get(headsign) || 0) + count);
    }
  }
  const headsign = [...headsigns]
    .sort(([a, countA], [b, countB]) => countB - countA || a.localeCompare(b))[0]?.[0];
  return first === null && last === null && !incomplete
    ? null
    : { first, last, incomplete, directionId, direction: headsign ? `Toward ${headsign}` : `Direction ${directionId}` };
}

function getStationLineSchedules(feed, code, now = Date.now()) {
  if (!feed || !feed.stationCodes.has(code)) return null;
  const local = getLocalServiceDate(now);
  const todayServices = getActiveServices(feed, local.date);
  if (!todayServices) return null;
  const yesterday = new Date(local.date.getTime() - 86400000);
  const previousServices = getActiveServices(feed, yesterday);
  const station = feed.schedules.get(code);
  if (!station) return [];

  const lines = [];
  for (const [line, services] of station) {
    for (const [directionKey, directionServices] of services) {
      const previous = summarizeLineServices(directionServices, previousServices);
      const usePrevious = previous?.last !== null && previous?.last !== undefined &&
        previous.last >= 86400 && local.seconds <= previous.last - 86400;
      const serviceDate = usePrevious ? yesterday : local.date;
      const summary = usePrevious ? previous : summarizeLineServices(directionServices, todayServices);
      if (!summary) continue;
      lines.push({
        line,
        directionKey,
        direction: summary.direction,
        serviceDay: DAYS[serviceDate.getUTCDay()],
        first: summary.first === null ? null : formatTime(summary.first, serviceDate, true),
        last: summary.last === null ? null : formatTime(summary.last, serviceDate, true),
        incomplete: summary.incomplete
      });
    }
  }
  return lines;
}

module.exports = { downloadRailGtfs, parseRailGtfs, getStationLineSchedules, feedCoversDate };
