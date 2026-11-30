const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const vm = require("node:vm");

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "node_helper") {
    return {
      create(definition) {
        return definition;
      }
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const helper = require("../node_helper");
Module._load = originalLoad;

const ROOT = path.resolve(__dirname, "..");
const SNAPSHOT_DIR = path.join(ROOT, ".cache");
const SNAPSHOT_FILE = path.join(SNAPSHOT_DIR, "dcmetro-last-good.json");

test("malformed socket values are rejected without uncaught coercion errors", () => {
  helper.start();
  const originalSend = helper.sendSocketNotification;
  const originalKey = process.env.WMATA_API_KEY;
  const sent = [];
  helper.sendSocketNotification = (notification, payload) => sent.push({ notification, payload });
  process.env.WMATA_API_KEY = "test-key";
  try {
    for (const payload of [
      [],
      "invalid",
      { stationCodes: [{ code: { toString: null } }] },
      { refreshInterval: { valueOf: null, toString: null } },
      { lineOrder: [{ toString: null }] }
    ]) {
      assert.doesNotThrow(() => helper.socketNotificationReceived("DC_METRO_CONFIG", payload));
      assert.equal(sent.at(-1).notification, "DC_METRO_ERROR");
      assert.equal(helper.config, null);
    }
    helper.config = { updateJitterMs: Number.MAX_VALUE };
    for (let index = 0; index < 10; index++) {
      const delay = helper.withJitter(Number.MAX_VALUE);
      assert.ok(Number.isFinite(delay) && delay >= 1000 && delay <= 2147483647);
    }
  } finally {
    helper.stop();
    helper.sendSocketNotification = originalSend;
    if (originalKey === undefined) delete process.env.WMATA_API_KEY;
    else process.env.WMATA_API_KEY = originalKey;
  }
});

function loadFrontendModule() {
  const source = fs.readFileSync(path.join(ROOT, "MMM-DCMetroTrains.js"), "utf8");
  let definition;
  const intervals = [];
  vm.runInNewContext(source, {
    Module: {
      register(name, moduleDefinition) {
        definition = moduleDefinition;
      }
    },
    Intl,
    console,
    setInterval(callback) {
      intervals.push(callback);
      return intervals.length;
    },
    clearInterval() {},
    document: {
      createElement() {
        return {
          children: [], textContent: "", style: {}, classList: { add() {} },
          appendChild(child) { this.children.push(child); }
        };
      }
    }
  });
  definition.testIntervals = intervals;
  return definition;
}

function withSnapshotFile(snapshotContent, runAssertions) {
  const hadSnapshot = fs.existsSync(SNAPSHOT_FILE);
  const original = hadSnapshot ? fs.readFileSync(SNAPSHOT_FILE, "utf8") : null;

  fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
  fs.writeFileSync(SNAPSHOT_FILE, snapshotContent, "utf8");

  try {
    runAssertions();
  } finally {
    if (hadSnapshot) {
      fs.writeFileSync(SNAPSHOT_FILE, original, "utf8");
    } else if (fs.existsSync(SNAPSHOT_FILE)) {
      fs.unlinkSync(SNAPSHOT_FILE);
      const remaining = fs.readdirSync(SNAPSHOT_DIR);
      if (!remaining.length) {
        fs.rmdirSync(SNAPSHOT_DIR);
      }
    }
  }
}

test("station-wide schedules combine linked platforms and handle overnight service", () => {
  helper.start();
  helper.stationLinks = { A01: ["C01"], C01: [] };
  const monday = {
    FirstTrains: [{ Time: "05:28" }],
    LastTrains: [{ Time: "00:10" }]
  };
  const friday = {
    FirstTrains: [{ Time: "05:28" }],
    LastTrains: [{ Time: "02:10" }]
  };
  const saturday = {
    FirstTrains: [{ Time: "06:28" }],
    LastTrains: [{ Time: "02:10" }]
  };
  const sunday = {
    FirstTrains: [{ Time: "06:28" }],
    LastTrains: [{ Time: "00:10" }]
  };
  const fetchedAt = Date.parse("2026-11-30T10:00:00Z");
  helper.stationTimes = {
    A01: { schedule: { Monday: monday, Friday: friday, Saturday: saturday, Sunday: sunday }, fetchedAt },
    C01: {
      schedule: {
        Monday: { FirstTrains: [{ Time: "05:21" }], LastTrains: [{ Time: "23:51" }, { Time: "00:02" }] },
        Friday: { FirstTrains: [{ Time: "05:21" }], LastTrains: [{ Time: "01:49" }] },
        Saturday: { FirstTrains: [{ Time: "06:21" }], LastTrains: [{ Time: "01:49" }] },
        Sunday: { FirstTrains: [{ Time: "06:21" }], LastTrains: [{ Time: "23:58" }, { Time: "00:02" }] }
      },
      fetchedAt
    }
  };
  const mondaySummary = helper.getStationServiceSummary("A01", Date.parse("2026-11-30T15:00:00Z"));
  assert.equal(mondaySummary.serviceDay, "Monday");
  assert.equal(mondaySummary.first, "5:21 AM");
  assert.equal(mondaySummary.last, "12:10 AM Tuesday");
  assert.equal(mondaySummary.incomplete, false);
  const sundayOvernight = helper.getStationServiceSummary("A01", Date.parse("2026-11-30T05:05:00Z"));
  assert.equal(sundayOvernight.serviceDay, "Sunday");
  assert.equal(sundayOvernight.last, "12:10 AM Monday");

  const overnight = helper.getStationServiceSummary("C01", Date.parse("2026-12-05T05:30:00Z"));
  assert.equal(overnight.serviceDay, "Friday");
  assert.equal(overnight.last, "2:10 AM Saturday");
  assert.equal(helper.getStationServiceSummary("A01", Date.parse("2026-12-05T07:11:00Z")).serviceDay, "Saturday");

  delete helper.stationTimes.C01;
  assert.equal(helper.getStationServiceSummary("A01", Date.parse("2026-11-30T15:00:00Z")).incomplete, true);
  helper.stationTimes.A01.failed = true;
  assert.equal(helper.getStationServiceSummary("A01", Date.parse("2026-11-30T15:00:00Z")).stale, true);
});

test("disabled schedules do not issue API requests and station overrides work", async () => {
  helper.start();
  helper.config = { metroBusOnlyMode: false, showFirstLastTrains: false };
  helper.stopped = false;
  assert.equal(helper.normalizeStationProfile("A01", 0).showFirstLastTrains, false);
  assert.equal(helper.normalizeStationProfile({ code: "A01", showFirstLastTrains: true }, 0).showFirstLastTrains, true);
  helper.config.showFirstLastTrains = true;
  assert.equal(helper.normalizeStationProfile({ code: "A01", showFirstLastTrains: false }, 0).showFirstLastTrains, false);
  helper.stationProfiles = [{ code: "A01", showFirstLastTrains: false }];
  const originalGetJson = helper.getJson;
  helper.getJson = () => { throw new Error("unexpected request"); };
  try {
    await helper.refreshStationTimes();
    assert.deepEqual(helper.stationTimes, {});
  } finally {
    helper.getJson = originalGetJson;
    helper.stop();
  }
});

test("schedule fetch retries failed platforms without breaking available schedules", async () => {
  helper.start();
  helper.config = { metroBusOnlyMode: false };
  helper.stopped = false;
  helper.stationProfiles = [{ code: "A01", showFirstLastTrains: true }];
  helper.stationLinks = { A01: ["C01"], C01: [] };
  const originalGetJson = helper.getJson;
  helper.getJson = async (url) => {
    if (url.endsWith("C01")) throw new Error("offline");
    return { StationTimes: [{ Code: "A01", Monday: { FirstTrains: [], LastTrains: [] } }] };
  };
  try {
    await helper.refreshStationTimes();
    assert.ok(helper.stationTimes.A01.schedule);
    assert.equal(helper.stationTimes.C01.failed, true);
    assert.ok(helper.stationTimes.C01.nextAttemptAt > Date.now());
  } finally {
    helper.getJson = originalGetJson;
    helper.stop();
  }
});

test("malformed cached schedules are discarded so retries can recover", async () => {
  helper.start();
  helper.config = { metroBusOnlyMode: false };
  helper.stopped = false;
  helper.stationProfiles = [{ code: "A15", showFirstLastTrains: true }];
  const originalFetchJson = helper.fetchJson;
  let requests = 0;
  helper.fetchJson = async () => {
    requests++;
    return requests === 1
      ? { StationTimes: [{ Code: "A15", Monday: {} }] }
      : { StationTimes: [{ Code: "A15", Monday: { FirstTrains: [{ Time: "05:00" }], LastTrains: [{ Time: "23:31" }] } }] };
  };
  try {
    await helper.refreshStationTimes();
    assert.equal(helper.stationTimes.A15.failed, true);
    helper.stationTimes.A15.nextAttemptAt = 0;
    await helper.refreshStationTimes();
    assert.equal(requests, 2);
    const summary = helper.getStationServiceSummary("A15", Date.parse("2026-11-30T15:00:00Z"));
    assert.equal(summary.first, "5:00 AM");
    assert.equal(summary.last, "11:31 PM");
  } finally {
    helper.fetchJson = originalFetchJson;
    helper.stop();
  }
});

test("first and last departures render as a single station summary", () => {
  const frontend = loadFrontendModule();
  const block = frontend.buildFirstLastTrains({
    serviceDay: "Monday", first: "5:21 AM", last: "12:10 AM Tuesday", incomplete: false, stale: false
  });
  assert.equal(block.children[0].textContent, "Scheduled departures - Monday");
  assert.equal(block.children[1].textContent, "First: 5:21 AM | Last: 12:10 AM Tuesday");
  assert.match(frontend.buildFirstLastTrains(null).textContent, /unavailable/);
});

test("shared request cache pruning drops expired entries and enforces cap", () => {
  helper.start();

  const now = Date.now();
  helper.requestCache = new Map();

  for (let i = 0; i < 5; i++) {
    helper.requestCache.set(`expired-${i}`, {
      data: { value: i },
      expiresAt: now - 1000,
      promise: null
    });
  }

  for (let i = 0; i < 70; i++) {
    helper.requestCache.set(`active-${i}`, {
      data: { value: i },
      expiresAt: now + 10000 + i,
      promise: null
    });
  }

  helper.requestCache.set("pending", {
    data: null,
    expiresAt: now - 1000,
    promise: Promise.resolve({ ok: true })
  });

  helper.pruneRequestCache(now);

  assert.ok(!helper.requestCache.has("expired-0"));
  assert.ok(helper.requestCache.has("pending"));
  assert.ok(helper.requestCache.size <= 64);
  assert.ok(!helper.requestCache.has("active-0"));
  assert.ok(!helper.requestCache.has("active-1"));
  assert.ok(helper.requestCache.has("active-69"));
});

test("snapshot restoration preserves fetched timestamp in outbound payload", () => {
  const snapshot = {
    fetchedAt: 111111,
    lastSuccessAt: 222222,
    stations: [{ code: "A01", predictions: [] }],
    busStops: [{ stopId: "1001195", predictions: [] }],
    incidents: [{ description: "Test incident" }]
  };

  withSnapshotFile(JSON.stringify(snapshot), () => {
    helper.start();
    helper.snapshotLoaded = false;

    helper.loadPersistedSnapshot();

    assert.equal(helper.latestDataTimestamp, 111111);
    assert.equal(helper.lastSuccessAt, 222222);
    assert.equal(helper.latestStations.length, 1);
    assert.equal(helper.latestBusStops.length, 1);

    let emitted = null;
    helper.instanceId = "test-instance";
    helper.sendSocketNotification = (notification, payload) => {
      emitted = { notification, payload };
    };

    helper.broadcastData();

    assert.ok(emitted);
    assert.equal(emitted.notification, "DC_METRO_DATA");
    assert.equal(emitted.payload.fetchedAt, 111111);
    assert.equal(emitted.payload.lastSuccessAt, 222222);
  });
});

test("snapshot writes are serialized and coalesce to the latest pending state", async (t) => {
  helper.start();
  const originalMkdir = fs.promises.mkdir;
  const originalWriteFile = fs.promises.writeFile;
  const originalRename = fs.promises.rename;
  let releaseFirst;
  const firstWrite = new Promise((resolve) => { releaseFirst = resolve; });
  let mkdirCalls = 0;
  const writes = [];
  fs.promises.mkdir = async () => {
    mkdirCalls += 1;
    if (mkdirCalls === 1) await firstWrite;
  };
  fs.promises.writeFile = async (_path, contents) => { writes.push(JSON.parse(contents)); };
  fs.promises.rename = async () => {};
  t.after(() => {
    helper.stop();
    fs.promises.mkdir = originalMkdir;
    fs.promises.writeFile = originalWriteFile;
    fs.promises.rename = originalRename;
  });

  helper.latestDataTimestamp = 1;
  const first = helper.persistLastGoodSnapshot();
  helper.latestDataTimestamp = 2;
  const second = helper.persistLastGoodSnapshot();
  helper.latestDataTimestamp = 3;
  const third = helper.persistLastGoodSnapshot();
  assert.equal(second, first);
  assert.equal(third, first);
  releaseFirst();
  await first;
  assert.deepEqual(writes.map((snapshot) => snapshot.fetchedAt), [1, 3]);
});

test("snapshot persistence waits for a state queued during drain completion", async (t) => {
  helper.start();
  const originalFlush = helper.flushPendingSnapshots;
  const originalMkdir = fs.promises.mkdir;
  const originalWriteFile = fs.promises.writeFile;
  const originalRename = fs.promises.rename;
  const writes = [];
  let drains = 0;
  fs.promises.mkdir = async () => {};
  fs.promises.writeFile = async (_path, contents) => { writes.push(JSON.parse(contents).fetchedAt); };
  fs.promises.rename = async () => {};
  helper.flushPendingSnapshots = async function () {
    drains += 1;
    if (drains === 1) {
      helper.pendingSnapshot = null;
      await Promise.resolve();
      helper.pendingSnapshot = {
        fetchedAt: 2,
        lastSuccessAt: 2,
        stations: [],
        busStops: [],
        incidents: []
      };
      return;
    }
    return originalFlush.call(this);
  };
  t.after(() => {
    helper.stop();
    helper.flushPendingSnapshots = originalFlush;
    fs.promises.mkdir = originalMkdir;
    fs.promises.writeFile = originalWriteFile;
    fs.promises.rename = originalRename;
  });

  helper.latestDataTimestamp = 1;
  await helper.persistLastGoodSnapshot();
  assert.deepEqual(writes, [2]);
  assert.equal(drains, 2);
});

test("initial prediction and incident refreshes run concurrently and publish once", async (t) => {
  helper.start();
  helper.stopped = false;
  helper.lifecycleGeneration = 1;
  helper.config = { metroBusOnlyMode: true };
  const originals = {
    predictions: helper.refreshPredictionsAndBus,
    incidents: helper.refreshIncidents,
    persist: helper.persistLastGoodSnapshot,
    broadcast: helper.broadcastData,
    schedulePrediction: helper.scheduleNextPredictionRefresh,
    scheduleIncident: helper.scheduleNextIncidentRefresh
  };
  let started = 0;
  let release;
  const barrier = new Promise((resolve) => { release = resolve; });
  let persisted = 0;
  let broadcast = 0;
  helper.refreshPredictionsAndBus = async (_generation, publish) => {
    assert.equal(publish, false);
    started += 1;
    await barrier;
    return true;
  };
  helper.refreshIncidents = async (_generation, publish) => {
    assert.equal(publish, false);
    started += 1;
    await barrier;
    return true;
  };
  helper.persistLastGoodSnapshot = () => { persisted += 1; };
  helper.broadcastData = () => { broadcast += 1; };
  helper.scheduleNextPredictionRefresh = () => {};
  helper.scheduleNextIncidentRefresh = () => {};
  t.after(() => {
    helper.stop();
    helper.refreshPredictionsAndBus = originals.predictions;
    helper.refreshIncidents = originals.incidents;
    helper.persistLastGoodSnapshot = originals.persist;
    helper.broadcastData = originals.broadcast;
    helper.scheduleNextPredictionRefresh = originals.schedulePrediction;
    helper.scheduleNextIncidentRefresh = originals.scheduleIncident;
  });

  const initialized = helper.initialize(1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(started, 2);
  release();
  await initialized;
  assert.equal(persisted, 1);
  assert.equal(broadcast, 1);
});

test("failed initial rail refresh preserves the last-good station snapshot", async (t) => {
  helper.start();
  helper.stopped = false;
  helper.lifecycleGeneration = 1;
  helper.config = { metroBusOnlyMode: false };
  helper.latestStations = [{ code: "A01", predictions: [{ destination: "Glenmont" }] }];
  helper.latestPredictions = [];
  const originals = {
    fetchStations: helper.fetchStations,
    validateStationProfiles: helper.validateStationProfiles,
    predictions: helper.refreshPredictionsAndBus,
    incidents: helper.refreshIncidents,
    persist: helper.persistLastGoodSnapshot,
    broadcast: helper.broadcastData,
    schedulePrediction: helper.scheduleNextPredictionRefresh,
    scheduleIncident: helper.scheduleNextIncidentRefresh
  };
  let persisted = 0;
  let broadcast = 0;
  helper.fetchStations = async () => {};
  helper.validateStationProfiles = () => {};
  helper.refreshPredictionsAndBus = async () => false;
  helper.refreshIncidents = async (_generation, _publish, updateStations) => {
    helper.latestIncidents = [{ lineCodes: ["RD"] }];
    assert.equal(updateStations, false);
    return true;
  };
  helper.persistLastGoodSnapshot = () => { persisted += 1; };
  helper.broadcastData = () => { broadcast += 1; };
  helper.scheduleNextPredictionRefresh = () => {};
  helper.scheduleNextIncidentRefresh = () => {};
  t.after(() => {
    helper.stop();
    helper.fetchStations = originals.fetchStations;
    helper.validateStationProfiles = originals.validateStationProfiles;
    helper.refreshPredictionsAndBus = originals.predictions;
    helper.refreshIncidents = originals.incidents;
    helper.persistLastGoodSnapshot = originals.persist;
    helper.broadcastData = originals.broadcast;
    helper.scheduleNextPredictionRefresh = originals.schedulePrediction;
    helper.scheduleNextIncidentRefresh = originals.scheduleIncident;
  });

  await helper.initialize(1);
  assert.equal(helper.latestStations[0].predictions[0].destination, "Glenmont");
  assert.equal(persisted, 0);
  assert.equal(broadcast, 0);
});

test("successful initial rail refresh rebuilds output with the final incident state", async (t) => {
  helper.start();
  helper.stopped = false;
  helper.lifecycleGeneration = 1;
  helper.config = {
    metroBusOnlyMode: false,
    summaryCount: 3,
    incidentSeverityFilter: "all",
    alertRules: []
  };
  helper.stationProfiles = [{
    code: "A01", name: "", priority: 0, lineFilter: [],
    destinationIncludes: [], alerts: [], groupByLine: false, showIncidents: true
  }];
  helper.stationMap = { A01: "Metro Center" };
  helper.latestPredictions = [{
    LocationCode: "A01", Line: "RD", DestinationName: "Glenmont",
    Group: "1", Min: "12", Car: "8"
  }];
  const originals = {
    fetchStations: helper.fetchStations,
    validateStationProfiles: helper.validateStationProfiles,
    predictions: helper.refreshPredictionsAndBus,
    incidents: helper.refreshIncidents,
    persist: helper.persistLastGoodSnapshot,
    broadcast: helper.broadcastData,
    schedulePrediction: helper.scheduleNextPredictionRefresh,
    scheduleIncident: helper.scheduleNextIncidentRefresh
  };
  let persisted = 0;
  let broadcast = 0;
  helper.fetchStations = async () => {};
  helper.validateStationProfiles = () => {};
  helper.refreshPredictionsAndBus = async () => true;
  helper.refreshIncidents = async () => {
    helper.latestIncidents = [{
      lineCodes: ["RD"], rank: 3, severity: "major",
      linesText: "Red", description: "Major delay"
    }];
    return true;
  };
  helper.persistLastGoodSnapshot = () => { persisted += 1; };
  helper.broadcastData = () => { broadcast += 1; };
  helper.scheduleNextPredictionRefresh = () => {};
  helper.scheduleNextIncidentRefresh = () => {};
  t.after(() => {
    helper.stop();
    helper.fetchStations = originals.fetchStations;
    helper.validateStationProfiles = originals.validateStationProfiles;
    helper.refreshPredictionsAndBus = originals.predictions;
    helper.refreshIncidents = originals.incidents;
    helper.persistLastGoodSnapshot = originals.persist;
    helper.broadcastData = originals.broadcast;
    helper.scheduleNextPredictionRefresh = originals.schedulePrediction;
    helper.scheduleNextIncidentRefresh = originals.scheduleIncident;
  });

  await helper.initialize(1);
  assert.equal(persisted, 1);
  assert.equal(broadcast, 1);
  assert.equal(helper.latestStations[0].predictions[0].statusClass, "alert");
  assert.match(helper.latestStations[0].conditionText, /service alert/);
});

test("frontend omits the WMATA API key from its socket payload", () => {
  const definition = loadFrontendModule();
  let requestPayload;
  const moduleInstance = Object.assign({}, definition, {
    config: Object.assign({}, definition.defaults, { apiKey: "renderer-key" }),
    identifier: "test-instance",
    sendSocketNotification(notification, payload) {
      if (notification === "DC_METRO_CONFIG") {
        requestPayload = payload;
      }
    },
    startRotation() {},
    startBusRotation() {},
    startUiTicker() {}
  });

  moduleInstance.start();

  assert.equal(Object.hasOwn(requestPayload, "apiKey"), false);
});

test("frontend skips the UI ticker when live age displays are disabled", () => {
  const definition = loadFrontendModule();
  const moduleInstance = Object.assign({}, definition, {
    config: { showFreshnessChip: false, showLastUpdated: false },
    uiTickTimer: null
  });
  moduleInstance.startUiTicker();
  assert.equal(definition.testIntervals.length, 0);
  moduleInstance.config.showLastUpdated = true;
  moduleInstance.startUiTicker();
  assert.equal(definition.testIntervals.length, 1);
});

test("frontend preserves grouped and flat arrivals and handles empty predictions", () => {
  const definition = loadFrontendModule();
  const renderer = {
    ...definition,
    config: { ...definition.defaults, showDirection: false, showCars: false, showStatus: false }
  };
  const station = {
    profile: {},
    predictions: [
      { line: "RD", destination: "Glenmont", displayMinutes: "5", minutesSort: 5, statusClass: "normal", alerts: [] },
      { line: "RD", destination: "Shady Grove", displayMinutes: "2", minutesSort: 2, statusClass: "normal", alerts: [] }
    ]
  };
  const text = (element) => [element.textContent, ...element.children.map(text)].join(" ");
  const grouped = renderer.buildArrivals(station, false);
  assert.equal(grouped.className, "dcmetro__groups");
  assert.match(text(grouped), /2 trains/);
  assert.ok(text(grouped).indexOf("Shady Grove") < text(grouped).indexOf("Glenmont"));
  renderer.config.groupByLine = false;
  assert.match(renderer.buildArrivals(station, false).className, /dcmetro__table--flat/);
  station.predictions = [];
  assert.match(text(renderer.buildArrivals(station, false)), /No upcoming trains/);
});

test("WMATA API key is accepted only from the server environment", () => {
  const previousApiKey = process.env.WMATA_API_KEY;
  process.env.WMATA_API_KEY = "server-key";

  try {
    assert.equal(helper.applyServerSecrets({ apiKey: "renderer-key" }).apiKey, "server-key");
    delete process.env.WMATA_API_KEY;
    assert.equal(helper.applyServerSecrets({ apiKey: "renderer-key" }).apiKey, "");
  } finally {
    if (previousApiKey === undefined) {
      delete process.env.WMATA_API_KEY;
    } else {
      process.env.WMATA_API_KEY = previousApiKey;
    }
  }
});

test("incident refresh rebuilds, persists, and broadcasts derived station data", async () => {
  helper.start();
  helper.stopped = false;
  helper.lifecycleGeneration = 1;
  helper.config = { metroBusOnlyMode: false };
  helper.latestPredictions = [{ LocationCode: "A01" }];

  const incidents = [{ description: "Red Line delay" }];
  const originalFetchIncidents = helper.fetchIncidents;
  const originalGroupPredictions = helper.groupPredictionsByStation;
  const originalBuildStationPayload = helper.buildStationPayload;
  const originalPersistLastGoodSnapshot = helper.persistLastGoodSnapshot;
  const originalBroadcastData = helper.broadcastData;
  let persisted = 0;
  let broadcast = 0;

  helper.fetchIncidents = async () => incidents;
  helper.groupPredictionsByStation = (predictions) => {
    assert.equal(predictions, helper.latestPredictions);
    return { A01: predictions };
  };
  helper.buildStationPayload = (grouped, currentIncidents) => [{
    grouped,
    incidents: currentIncidents
  }];
  helper.persistLastGoodSnapshot = () => {
    persisted += 1;
  };
  helper.broadcastData = () => {
    broadcast += 1;
  };

  try {
    await helper.refreshIncidents(1);

    assert.equal(helper.latestIncidents, incidents);
    assert.equal(helper.latestStations[0].incidents, incidents);
    assert.equal(helper.latestStations[0].grouped.A01, helper.latestPredictions);
    assert.equal(persisted, 1);
    assert.equal(broadcast, 1);
  } finally {
    helper.fetchIncidents = originalFetchIncidents;
    helper.groupPredictionsByStation = originalGroupPredictions;
    helper.buildStationPayload = originalBuildStationPayload;
    helper.persistLastGoodSnapshot = originalPersistLastGoodSnapshot;
    helper.broadcastData = originalBroadcastData;
  }
});

test("station payload computes shared incident and threshold data once", (t) => {
  helper.start();
  helper.config = { alertRules: [], summaryCount: 3, incidentSeverityFilter: "all" };
  helper.stationProfiles = [
    { code: "A01", priority: 0, lineFilter: [], destinationIncludes: [], alerts: [] },
    { code: "A02", priority: 1, lineFilter: [], destinationIncludes: [], alerts: [] }
  ];
  helper.stationMap = { A01: "One", A02: "Two" };
  const originalIncidentLines = helper.collectIncidentLines;
  const originalThresholds = helper.getStatusThresholds;
  let incidentCalls = 0;
  let thresholdCalls = 0;
  helper.collectIncidentLines = (incidents) => {
    incidentCalls += 1;
    return originalIncidentLines.call(helper, incidents);
  };
  helper.getStatusThresholds = () => {
    thresholdCalls += 1;
    return originalThresholds.call(helper);
  };
  t.after(() => {
    helper.stop();
    helper.collectIncidentLines = originalIncidentLines;
    helper.getStatusThresholds = originalThresholds;
  });

  const prediction = {
    line: "RD", destination: "Glenmont", direction: "N", displayMinutes: "3",
    minutesSort: 3, cars: "8"
  };
  const payload = helper.buildStationPayload(
    { A01: [prediction], A02: [prediction] },
    [{ rank: 1, severity: "minor", lineCodes: ["RD"], linesText: "Red", description: "Delay" }]
  );
  assert.equal(payload.length, 2);
  assert.equal(incidentCalls, 1);
  assert.equal(thresholdCalls, 1);
  assert.equal(helper.matchesDestinationFilter("Glenmont", [" Glenmont "]), true);
});

test("completed async refresh does not restart prediction timer after stop", async () => {
  helper.start();
  helper.stopped = false;
  helper.lifecycleGeneration = 7;
  helper.config = {
    refreshInterval: 5000,
    updateJitterMs: 0
  };

  const originalSetTimeout = global.setTimeout;
  const originalClearTimeout = global.clearTimeout;
  const originalRefresh = helper.refreshPredictionsAndBus;
  const scheduledCallbacks = [];
  let finishRefresh;

  global.setTimeout = (callback) => {
    scheduledCallbacks.push(callback);
    return { callback };
  };
  global.clearTimeout = () => {};
  helper.refreshPredictionsAndBus = () => new Promise((resolve) => {
    finishRefresh = resolve;
  });

  try {
    helper.scheduleNextPredictionRefresh(7);
    assert.equal(scheduledCallbacks.length, 1);

    const pendingCallback = scheduledCallbacks[0]();
    helper.stop();
    finishRefresh(true);
    await pendingCallback;

    assert.equal(scheduledCallbacks.length, 1);
    assert.equal(helper.fetchTimer, null);
  } finally {
    global.setTimeout = originalSetTimeout;
    global.clearTimeout = originalClearTimeout;
    helper.refreshPredictionsAndBus = originalRefresh;
  }
});

test("Metrobus stop validation caps profiles and fetches at bounded concurrency", async () => {
  helper.start();
  const configuredStops = Array.from({ length: 25 }, (_, index) => `stop-${index}`);
  helper.config = {
    apiKey: "test-key",
    showMetroBus: true,
    metroBusOnlyMode: false,
    metroBusStops: configuredStops,
    metroBusMaxRows: 5,
    metroBusRouteFilter: []
  };

  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    assert.equal(helper.validateConfig(), false);
  } finally {
    console.error = originalConsoleError;
  }

  helper.busStopProfiles = helper.resolveMetroBusStopProfiles();
  assert.equal(helper.busStopProfiles.length, 20);

  const originalGetJson = helper.getJson;
  let activeRequests = 0;
  let maxActiveRequests = 0;

  helper.getJson = async () => {
    activeRequests += 1;
    maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
    await new Promise((resolve) => setImmediate(resolve));
    activeRequests -= 1;
    return { Predictions: [] };
  };

  try {
    const stops = await helper.fetchMetroBusPredictions();
    assert.equal(stops.length, 20);
    assert.equal(maxActiveRequests, 4);
  } finally {
    helper.getJson = originalGetJson;
  }
});
