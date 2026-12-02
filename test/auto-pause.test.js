import { pauseSeconds, pedalling, tick } from '../src/auto-pause.js';

describe('auto pause', () => {
    test('the delay set in You; never set is 5 s, 0 is off', () => {
        expect(pauseSeconds({ autoPauseSeconds: 10 })).toBe(10);
        expect(pauseSeconds({ autoPauseSeconds: 0 })).toBe(0);
        // Auuki's switch, turned off for good by an FTP test, does not count
        expect(pauseSeconds({ autoPause: false })).toBe(5);
        expect(pauseSeconds(null)).toBe(5);
    });

    test('pedalling: the cadence decides once it has shown one, the power otherwise', () => {
        const now = 100000;
        const at = { cadenceAt: now - 500, powerAt: now - 500, now };
        // after you stop the flywheel still shows watts: the cadence says stopped
        expect(pedalling({ ...at, cadence: 0, power: 120, sawCadence: true })).toBe(false);
        expect(pedalling({ ...at, cadence: 88, power: 0, sawCadence: true })).toBe(true);
        // a trainer that always says 0 rpm: the power
        expect(pedalling({ ...at, cadence: 0, power: 150, sawCadence: false })).toBe(true);
        expect(pedalling({ ...at, cadence: 0, power: 10, sawCadence: false })).toBe(false);
        // the cadence sensor went quiet: the power
        expect(pedalling({ ...at, cadenceAt: now - 5000, cadence: 90, power: 150, sawCadence: true })).toBe(true);
        // nothing for 3 s: stopped (some trainers stop sending when the wheel stops)
        expect(pedalling({ cadence: 90, cadenceAt: now - 4000, power: 200, powerAt: now - 4000, sawCadence: true, now })).toBe(false);
        expect(pedalling({ cadence: 0, cadenceAt: NaN, power: 0, powerAt: NaN, sawCadence: false, now })).toBe(false);
    });

    test('a pause after the delay, going on at the first pedal stroke, only after its own pause', () => {
        let state = { still: 0, auto: false };
        const run = (input) => { const r = tick(state, { seconds: 3, test: false, ...input }); state = r.state; return r.action; };
        expect(run({ status: 'started', moving: false })).toBe(null);
        expect(run({ status: 'started', moving: false })).toBe(null);
        expect(run({ status: 'started', moving: true })).toBe(null);   // a stroke starts the count again
        expect(run({ status: 'started', moving: false })).toBe(null);
        expect(run({ status: 'started', moving: false })).toBe(null);
        expect(run({ status: 'started', moving: false })).toBe('pause');
        expect(run({ status: 'paused', moving: false })).toBe(null);
        expect(run({ status: 'paused', moving: true })).toBe('resume');
        // a pause made by hand (auto false) stays until ▶
        state = { still: 0, auto: false };
        expect(run({ status: 'paused', moving: true })).toBe(null);
        // off, and FTP tests: never
        state = { still: 0, auto: false };
        for(let i = 0; i < 10; i++) expect(tick(state, { status: 'started', moving: false, seconds: 0, test: false }).action).toBe(null);
        for(let i = 0; i < 10; i++) { const r = tick(state, { status: 'started', moving: false, seconds: 3, test: true }); state = r.state; expect(r.action).toBe(null); }
    });
});
