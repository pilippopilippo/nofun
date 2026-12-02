//
// Auto pause: the ride pauses when you stop pedalling, and goes on as soon as you pedal again
//
// Every second, while the timer runs: are you pedalling? From the cadence when the trainer or
// a sensor gives one (after you stop, the flywheel keeps showing watts for a few seconds, the
// cadence drops at once), from the power otherwise. Data older than 3 s counts as stopped: some
// trainers stop sending when the wheel stops; but with no data at all in this ride (no device:
// nofun only keeps the time) there is nothing to tell, and the ride never pauses by itself;
// after you go on by hand it waits for data again (a trainer gone quiet would pause the ride
// again and again). After the seconds set in You (Off, 3, 5, 10 s;
// 5 s if never set) the timer pauses; it goes on by itself at the first pedal stroke, only
// after a pause it made itself (a pause you made is yours to end). Not in FTP tests: their
// result needs the ride as it went.
//
// Auuki paused after 4 s of power 0 from the power stream only: with no data flowing, or watts
// from the flywheel, it never paused; and an FTP test turned it off for good (it wrote
// autoPause off into the settings), so after the first test it was simply gone.
//

import { xf } from './functions.js';

const DEFAULT_SECONDS = 5;
const CHOICES         = [0, 3, 5, 10];
const FRESH_MS        = 3000;
const CADENCE_MOVING  = 5;   // rpm: some sensors report a few rpm while coasting to a stop
const POWER_MOVING    = 25;  // W

// the delay set in You: 0 is off; never set (or Auuki's old switch) is the default
function pauseSeconds(sources) {
    const seconds = sources?.autoPauseSeconds;
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : DEFAULT_SECONDS;
}

// are you pedalling? { cadence, cadenceAt, power, powerAt, sawCadence, now }
function pedalling({ cadence, cadenceAt, power, powerAt, sawCadence, now }) {
    const fresh = (at) => Number.isFinite(at) && now - at <= FRESH_MS;
    // a cadence that has shown a value this ride decides; a trainer that always says 0
    // (no cadence sensor) leaves it to the power
    if(sawCadence && fresh(cadenceAt)) return cadence > CADENCE_MOVING;
    return fresh(powerAt) && power > POWER_MOVING;
}

// one second: the new state and what to do ('pause', 'resume' or null)
// state: { still: seconds without pedalling, auto: the pause is ours }
function tick(state, { status, seconds, moving, test }) {
    if(status === 'started') {
        if(!(seconds > 0) || test || moving) return { state: { still: 0, auto: false }, action: null };
        const still = state.still + 1;
        if(still >= seconds) return { state: { still: 0, auto: true }, action: 'pause' };
        return { state: { still, auto: false }, action: null };
    }
    if(status === 'paused') {
        if(state.auto && moving) return { state: { still: 0, auto: false }, action: 'resume' };
        return { state, action: null };
    }
    return { state: { still: 0, auto: false }, action: null };
}

const isTest = (workout) => Boolean(workout?.meta?.category?.toLowerCase().includes('test'));

function AutoPause() {
    const s = {
        cadence: 0, cadenceAt: NaN, power: 0, powerAt: NaN, sawCadence: false, sawData: false,
        status: 'stopped', sources: null, test: false, machine: { still: 0, auto: false },
    };

    xf.sub('db:cadence', (cadence) => {
        s.cadence = cadence;
        s.cadenceAt = Date.now();
        s.sawData = true;
        if(cadence > CADENCE_MOVING) s.sawCadence = true;
    });
    xf.sub('db:power', (power) => {
        s.power = power;
        s.powerAt = Date.now();
        s.sawData = true;
    });
    xf.sub('db:sources', (sources) => { s.sources = sources; });
    xf.sub('db:workout', (workout) => { s.test = isTest(workout); });
    xf.sub('db:watchStatus', (status) => {
        // a pause or a start by hand: the pause is not ours any more
        if(status !== s.status && !(status === 'paused' && s.pausing)) s.machine = { still: 0, auto: false };
        // a new ride, or going on by hand: wait for data before pausing
        if(status === 'started' && s.status !== 'started' && !s.resuming) s.sawData = false;
        s.status = status;
        xf.dispatch('nofun:auto-paused', s.status === 'paused' && s.machine.auto);
    });

    setInterval(() => {
        // no data in this ride: nothing says you stopped
        const moving = !s.sawData || pedalling({ ...s, now: Date.now() });
        const { state, action } = tick(s.machine, {
            status: s.status, seconds: pauseSeconds(s.sources), moving, test: s.test,
        });
        s.machine = state;
        if(action === 'pause') {
            s.pausing = true;
            xf.dispatch('ui:watchPause');
            s.pausing = false;
            xf.dispatch('nofun:auto-paused', true);
        }
        if(action === 'resume') {
            s.resuming = true;
            xf.dispatch('ui:watchResume');
            s.resuming = false;
        }
    }, 1000);

    return Object.freeze({ state: s });
}

export { AutoPause, pauseSeconds, pedalling, tick, CHOICES, DEFAULT_SECONDS };
