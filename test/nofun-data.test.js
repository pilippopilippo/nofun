/**
 * @jest-environment jsdom
 */
import { snapshot, restore } from '../src/backup.js';
import { loadProfile, saveProfile, loadHistory, addFtpResult } from '../src/profile.js';
import { bestAverage, rampFtp, rampTick, buildRampWorkout, isRampWorkout, RAMP } from '../src/ramp-test.js';
import { models } from '../src/models/models.js';

describe('backup', () => {
    beforeEach(() => localStorage.clear());
    test('snapshot and restore every entry', () => {
        localStorage.setItem('ftp', '250');
        localStorage.setItem('nofun:plan-state', '{"planId":"maintenance","start":"2026-11-09","done":{}}');
        const backup = JSON.parse(JSON.stringify(snapshot()));
        expect(backup.format).toBe('nofun-backup');
        localStorage.clear();
        expect(restore(backup)).toBe(2);
        expect(localStorage.getItem('ftp')).toBe('250');
    });
    test('refuses other files', () => {
        expect(() => restore({ hello: 'world' })).toThrow('not a nofun backup');
    });
});

describe('profile and FTP history', () => {
    beforeEach(() => localStorage.clear());
    test('name and history, newest first', () => {
        saveProfile({ name: '  pilippopilippo  ' });
        expect(loadProfile().name).toBe('pilippopilippo');
        addFtpResult({ date: '2026-10-01T10:00:00Z', ftp: 240, source: 'setup' });
        addFtpResult({ date: '2026-11-09T10:00:00Z', ftp: 252, source: 'ramp', best1min: 336 });
        expect(loadHistory().map((e) => e.ftp)).toEqual([252, 240]);
    });
});

describe('ramp test', () => {
    test('best minute and FTP', () => {
        const samples = [...Array(120)].map((_, i) => 100 + i); // rising power
        expect(bestAverage(samples)).toBe(Math.round((160 + 219) / 2));
        expect(rampFtp(336)).toBe(252);
    });
    test('ends after 5 s under 50 rpm or under half the target', () => {
        let c = {};
        for(let i = 0; i < 4; i++) { c = rampTick(c, { cadence: 40, power: 300, target: 320 }); expect(c.end).toBe(false); }
        expect(rampTick(c, { cadence: 40, power: 300, target: 320 }).end).toBe(true);
        c = {};
        for(let i = 0; i < 5; i++) c = rampTick(c, { cadence: 85, power: 120, target: 320 });
        expect(c.end).toBe(true);
        expect(rampTick({ lowCadence: 4 }, { cadence: 90, power: 320, target: 320 }).end).toBe(false);
    });
    test('no cadence from the devices: 0 rpm does not end it, the power does', () => {
        let c = {};
        for(let i = 0; i < 10; i++) c = rampTick(c, { cadence: 0, power: 300, target: 320, cadenceKnown: false });
        expect(c.end).toBe(false);
        for(let i = 0; i < 5; i++) c = rampTick(c, { cadence: 0, power: 0, target: 320, cadenceKnown: false });
        expect(c.end).toBe(true);
    });
    test('the workout: warm-up, the ramp as one interval, cool-down', () => {
        const workout = buildRampWorkout((x) => models.workout.parse(x));
        expect(isRampWorkout(workout)).toBe(true);
        expect(workout.intervals.length).toBe(3);
        const ramp = workout.intervals[1];
        expect(ramp.steps.length).toBe((RAMP.max - RAMP.start) / RAMP.step + 1);
        expect(ramp.steps[0].power).toBe(100);
        expect(ramp.steps[1].power).toBe(120);
        expect(ramp.duration).toBe(ramp.steps.length * 60);
        expect(models.ftp.toAbsolute(ramp.steps[3].power, 250)).toBe(160);
    });
});

import { buildTwentyWorkout, twentyFtp, testOf, TWENTY } from '../src/ramp-test.js';

describe('20-minute test', () => {
    test('warm-up and openers in ERG, 20 minutes on a slope, cool-down', () => {
        const workout = buildTwentyWorkout((x) => models.workout.parse(x));
        expect(testOf(workout)).toBe(TWENTY);
        const main = workout.intervals[workout.measured];
        expect(main.duration).toBe(1200);
        expect(main.steps[0].slope).toBe(1);
        expect(main.steps[0].power).toBe(0);
        expect(workout.intervals[0].steps[0].power).toBeGreaterThan(0);
        expect(workout.intervals.at(-1).duration).toBe(600);
    });
    test('FTP is 95% of the 20-minute average', () => {
        expect(twentyFtp(265)).toBe(252);
    });
});

describe('workout list', () => {
    test('both automatic tests first, no manual Ramp Test from Auuki', () => {
        const list = models.workouts.defaultValue();
        expect(list.slice(0, 2).map((w) => w.meta.name)).toEqual(['Ramp test', '20-minute test']);
        expect(list.filter((w) => w.meta.name === 'Ramp Test').length).toBe(0);
        expect(list.every((w) => w.id)).toBe(true);
        const twenty = list[1];
        expect(twenty.intervals[twenty.measured].steps[0].slope).toBe(1);
    });
});

import { xf } from '../src/functions.js';
import { FtpTests } from '../src/ramp-test.js';
import { setFtpApplied } from '../src/profile.js';

describe('ramp test, riding', () => {
    // one FtpTests for all: its listeners stay on the window
    let tests;
    let results = [];
    const db = (prop, value) => xf.dispatch(`db:${prop}`, { [prop]: value });
    const flush = () => Promise.resolve();
    // seconds of the ramp, the power on each 1-minute step from 100 W unless given
    function ride(seconds, { cadence, power } = {}) {
        for(let i = 0; i < seconds; i++) {
            const target = 100 + 20 * Math.floor(tests.state.samples.length / 60);
            db('powerTarget', target);
            db('power', power ?? target);
            if(cadence !== undefined) db('cadence', cadence);
            jest.advanceTimersByTime(1000);
        }
    }
    beforeAll(() => {
        jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
        tests = FtpTests();
        xf.sub('nofun:ramp-result', (result) => results.push(result));
    });
    afterAll(() => jest.useRealTimers());
    beforeEach(() => {
        localStorage.clear();
        results = [];
        tests.state.sawCadence = false;
        db('watchStatus', 'stopped');
        db('workout', buildRampWorkout((x) => models.workout.parse(x)));
        db('intervalIndex', 1);
        db('watchStatus', 'started');
    });

    test('a trainer without cadence: the ramp goes on, and ends when the power drops', () => {
        ride(300, { cadence: 0 });
        expect(results).toEqual([]);
        ride(5, { cadence: 0, power: 0 });
        expect(results.length).toBe(1);
        expect(results[0]).toMatchObject({ test: 'ramp', best1min: 180, ftp: 135, seconds: 305, reason: 'auto' });
    });
    test('with a cadence, 5 s under 50 rpm end it', () => {
        ride(130, { cadence: 85 });
        expect(results).toEqual([]);
        ride(5, { cadence: 40 });
        expect(results.length).toBe(1);
        expect(results[0].reason).toBe('auto');
    });
    test('the result is in the history at once, as not used; Use marks it used', () => {
        ride(130, { cadence: 85 });
        ride(5, { cadence: 40 });
        const [entry] = loadHistory();
        expect(entry).toMatchObject({ ftp: results[0].ftp, source: 'ramp', best1min: results[0].best1min, applied: false, date: results[0].date });
        expect(setFtpApplied(results[0].date)).toBe(true);
        expect(loadHistory()[0].applied).toBe(true);
        expect(loadHistory().length).toBe(1);
    });
    test('a reload brings the samples back with the ride', async () => {
        ride(200, { cadence: 85 });
        const kept = JSON.parse(JSON.stringify(tests.save()));
        db('workout', buildRampWorkout((x) => models.workout.parse(x))); // the page again
        expect(tests.state.samples.length).toBe(0);
        tests.load(kept);
        expect(tests.state.samples.length).toBe(200);
        ride(40, { cadence: 85 });
        db('intervalIndex', 2); // lap: the cool-down
        await flush();
        expect(results.length).toBe(1);
        expect(results[0]).toMatchObject({ seconds: 240, best1min: 160, reason: 'lap' });
    });
    test('another test is not brought back', () => {
        tests.load({ test: 'twenty', samples: [1, 2, 3] });
        expect(tests.state.samples.length).toBe(0);
    });
    test('Discard: no result', async () => {
        ride(200, { cadence: 85 });
        db('intervalIndex', 0); // the ride's reset, then ride-keep says it was thrown away
        xf.dispatch('nofun:ride-discarded');
        await flush();
        expect(results).toEqual([]);
        expect(loadHistory()).toEqual([]);
    });
    test('Stop, then Start again: a new test from zero', () => {
        ride(130, { cadence: 85 });
        db('watchStatus', 'stopped');
        xf.dispatch('watch:stopped');
        expect(results.length).toBe(1);
        db('watchStatus', 'started');
        expect(tests.state.samples.length).toBe(0);
        ride(150, { cadence: 85 });
        xf.dispatch('watch:stopped');
        expect(results.length).toBe(2);
        expect(results[1].seconds).toBe(150);
    });
});

describe('FTP limits', () => {
    test('50 to 600 W, as in the forms', () => {
        expect(models.ftp.isValid(600)).toBe(true);
        expect(models.ftp.isValid(520)).toBe(true);
        expect(models.ftp.isValid(601)).toBe(false);
        expect(models.ftp.isValid(49)).toBe(false);
        expect(models.ftp.set(520)).toBe(520);
    });
});
