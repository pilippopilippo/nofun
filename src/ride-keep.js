//
// Ride keep: a ride that is not finished survives a reload, Back, a closed tab or a crash
//
// While a ride is on (started or paused) it is saved: at its first second, then every 5 s, at
// every pause, and when the page goes to the background or away. The save when the page goes
// away may not finish (the browser can drop IndexedDB writes of a page it unloads), so the
// first second counts: before it, a reload in the first 5 s of a ride lost it 4 times in 10. Auuki's own session (the records, laps, timer, the
// workout and where you are in it) goes to IndexedDB; what nofun adds (the summary of the
// ride, the power and cadence drawn on the workout graph, the interval's samples for NP) to
// localStorage, from the parts that keep() registered.
//
// When the app opens and finds a ride that was not finished, the ride is paused where it was
// left, Ride opens on it (not Plan, and the plan's ride of the day does not replace it), and
// the rider chooses: go on, end it and save it, or throw it away (ride-flow.js). Before a
// reload, Back or closing the tab during a ride, the browser asks first.
//
// Auuki saved its session every 60 s and on beforeunload only (often too late to finish);
// on reload nofun then opened Plan and put the plan's workout in place of the one being
// ridden, so the ride looked gone. After Stop the old session stayed saved and could come
// back.
//

import { xf } from './functions.js';
import { models } from './models/models.js';

const KEY = 'nofun:ride-keep';
const EVERY = 5; // seconds

// the seconds of riding at which the ride is saved: the first, then every EVERY
const saveDue = (elapsed) => elapsed === 1 || (elapsed > 0 && elapsed % EVERY === 0);

const parts = new Map();
let unfinished = false;
// nothing is saved until the app has looked for a ride to bring back: the pause that comes
// with bringing it back would otherwise save the empty page over what was kept
let ready = false;

// a part of nofun that has something to keep for the ride: { save() -> JSON, load(data) }
function keep(name, part) {
    parts.set(name, part);
}

function saveParts() {
    try {
        const data = {};
        for(const [name, part] of parts) data[name] = part.save();
        localStorage.setItem(KEY, JSON.stringify(data));
    } catch(e) { /* a full or blocked storage: Auuki's session still has the ride */ }
}

function loadParts() {
    let data = null;
    try { data = JSON.parse(localStorage.getItem(KEY)); } catch(e) { data = null; }
    if(!data) return;
    for(const [name, part] of parts) {
        if(data[name] !== undefined && data[name] !== null) {
            try { part.load(data[name]); } catch(e) { console.warn(`ride-keep: ${name} not restored`, e); }
        }
    }
}

function clearParts() {
    try { localStorage.removeItem(KEY); } catch(e) { /* nothing kept */ }
}

const rideOn = (db) => db.watchStatus !== 'stopped' && db.elapsed > 0;

function save(db) {
    if(!ready || !rideOn(db)) return;
    models.session.backup(db);
    saveParts();
}

// where the ride was left, for the rider to choose what to do with it
function summary(db) {
    const intervals = db.workout?.intervals ?? [];
    const total = intervals.reduce((sum, i) => sum + (i?.duration ?? 0), 0);
    const before = intervals.slice(0, db.intervalIndex).reduce((sum, i) => sum + (i?.duration ?? 0), 0);
    const duration = intervals[db.intervalIndex]?.duration ?? 0;
    const done = before + Math.min(duration, Math.max(0, duration - (db.lapTime ?? duration)));
    return {
        name: db.workout?.meta?.name ?? 'Ride',
        elapsed: db.elapsed,
        interval: Math.min(db.intervalIndex + 1, intervals.length),
        intervals: intervals.length,
        left: db.workoutStatus === 'started' && total > 0 ? Math.max(0, total - done) : null,
    };
}

function RideKeep() {
    // the first second of riding, then every 5 s, and at every pause
    xf.reg('watch:elapsed', (elapsed, db) => {
        if(db.watchStatus === 'started' && saveDue(elapsed)) save(db);
    });
    xf.reg('watch:paused', (_, db) => save(db));
    xf.reg('nofun:ride-save', (_, db) => save(db));
    const now = () => xf.dispatch('nofun:ride-save');
    let riding = false;
    xf.sub('db:watchStatus', (status) => { riding = status !== 'stopped'; });
    document.addEventListener('visibilitychange', () => { if(document.visibilityState === 'hidden') now(); });
    window.addEventListener('pagehide', now);
    // a reload, Back or closing the tab during a ride: the browser asks first
    window.addEventListener('beforeunload', (e) => {
        now();
        if(riding) {
            e.preventDefault();
            e.returnValue = '';
        }
    });

    // the ride ended and was saved (Stop, or the end of the workout): nothing left to bring
    // back; the session saved now is empty, so it is cleared at the next start
    xf.reg('activity:save:success', (_, db) => {
        unfinished = false;
        models.session.backup(db);
        clearParts();
    });

    // the app opened: Auuki put its saved session back (db.js) and the watch paused it
    xf.reg('workout:restore', (_, db) => {
        ready = true;
        if(!rideOn(db)) {
            clearParts();
            return;
        }
        unfinished = true;
        loadParts();
        xf.dispatch('nofun:ride-restored', summary(db));
        xf.dispatch('ui:page-set', 'home');
    });

    // a trainer that connects during a ride (again after a reload, or after a dropout) gets the
    // current mode and target at once: it is only sent a target when the target changes, and
    // the next change could be the next interval, minutes away. A second later, when it has
    // given nofun control.
    xf.reg('ble:controllable:connected', (_, db) => {
        if(db.watchStatus === 'stopped') return;
        setTimeout(() => xf.dispatch('ui:mode-set', db.mode), 1000);
    });

    // the rider throws the ride away: nothing saved, a clean start
    xf.reg('nofun:ride-discard', (_, db) => {
        for(const m of [models.powerLap, models.powerAvg, models.cadenceLap, models.cadenceAvg, models.heartRateLap, models.heartRateAvg, models.kcal]) {
            m.reset();
            m.state = 0;
            m.prev = 0;
        }
        models.session.reset(db);
        db.workoutStatus = 'stopped';
        db.watchStatus = 'stopped';
        models.session.backup(db);
        clearParts();
        unfinished = false;
        xf.dispatch('nofun:ride-discarded');
    });
    xf.sub('db:watchStatus', (status) => { if(status === 'started') unfinished = false; });
}

// a ride was found unfinished when the app opened, and is waiting for the rider's choice
const rideUnfinished = () => unfinished;

export { RideKeep, keep, rideUnfinished, summary, saveDue };
