/**
 * @jest-environment jsdom
 */
import {
    parseDuration, formatDuration, parsePower, formatPower, otherUnit,
    rowToInterval, rowErrors, buildWorkout, toZwo,
    isEditable, intervalToRow, workoutToEditable,
} from '../../src/views/editor.js';
import { models } from '../../src/models/models.js';

describe('Create: values as typed', () => {
    test('durations: minutes, m:ss, h:mm:ss, seconds', () => {
        expect(parseDuration('5')).toBe(300);
        expect(parseDuration('5m')).toBe(300);
        expect(parseDuration('1.5')).toBe(90);
        expect(parseDuration('90s')).toBe(90);
        expect(parseDuration('5:30')).toBe(330);
        expect(parseDuration(' 1:05:00 ')).toBe(3900);
        for(const bad of ['', '0', '5:75', 'abc', '-3', '1:2:3:4']) expect(parseDuration(bad)).toBeNaN();
        expect(formatDuration(330)).toBe('5:30');
        expect(formatDuration(3900)).toBe('1:05:00');
        expect(formatDuration(NaN)).toBe('');
    });
    test('power in watts or in % of FTP, either unit typed with its sign', () => {
        expect(parsePower('150', 'w', 250)).toBe(0.6);
        expect(parsePower('60', 'pct', 250)).toBe(0.6);
        expect(parsePower('150 W', 'pct', 250)).toBe(0.6);
        expect(parsePower('60%', 'w', 250)).toBe(0.6);
        expect(parsePower('', 'w', 250)).toBe(null);
        expect(parsePower('fast', 'w', 250)).toBeNaN();
        expect(parsePower('150', 'w', 0)).toBeNaN();
        expect(formatPower(0.6, 'w', 250)).toBe('150');
        expect(formatPower(0.6, 'pct', 250)).toBe('60');
        expect(otherUnit(0.6, 'w', 250)).toBe('60% FTP');
        expect(otherUnit(0.6, 'pct', 250)).toBe('150 W');
    });
});

describe('Create: intervals and the workout', () => {
    test('a steady interval keeps its cadence; a slope replaces the power', () => {
        expect(rowToInterval({ duration: 300, power: 0.6, ramp: null, cadence: 90, slope: null }))
            .toEqual({ duration: 300, steps: [{ duration: 300, power: 0.6, cadence: 90 }] });
        expect(rowToInterval({ duration: 120, power: 0.6, ramp: null, cadence: null, slope: 4 }))
            .toEqual({ duration: 120, steps: [{ duration: 120, slope: 4 }] });
        // a "ramp" to the same power is steady
        expect(rowToInterval({ duration: 60, power: 0.6, ramp: 0.6, cadence: null, slope: null }).steps).toHaveLength(1);
    });
    test('a ramp: steps of 10 s from one power to the other, the last takes what is left', () => {
        const ramp = rowToInterval({ duration: 65, power: 0.5, ramp: 0.7, cadence: null, slope: null });
        expect(ramp.steps).toHaveLength(6);
        expect(ramp.steps.reduce((s, st) => s + st.duration, 0)).toBe(65);
        expect(ramp.steps[0].power).toBe(0.5);
        expect(ramp.steps[5]).toEqual({ duration: 15, power: 0.7 });
        // short ramps still go from one end to the other
        expect(rowToInterval({ duration: 12, power: 0.5, ramp: 0.7, cadence: null, slope: null }).steps.map((s) => s.power)).toEqual([0.5, 0.7]);
    });
    test('what is wrong with a row, field by field', () => {
        expect(rowErrors({ duration: 300, power: 0.6, ramp: null, cadence: null, slope: null })).toEqual([]);
        expect(rowErrors({ duration: NaN, power: NaN, ramp: NaN, cadence: NaN, slope: null }).map(([f]) => f))
            .toEqual(['duration', 'power', 'ramp', 'cadence']);
        // with a slope the power is not needed
        expect(rowErrors({ duration: 60, power: NaN, ramp: null, cadence: null, slope: 3 })).toEqual([]);
    });
    test('saved as .zwo and read back as the library reads an upload', () => {
        const rows = [
            { duration: 600, power: 0.5, ramp: 0.75, cadence: 90, slope: null },
            { duration: 300, power: 1.05, ramp: null, cadence: 95, slope: null },
            { duration: 120, power: NaN, ramp: null, cadence: null, slope: 4 },
            { duration: 65, power: 0.7, ramp: 0.4, cadence: null, slope: null },
        ];
        const workout = buildWorkout({ name: '  ', category: '', description: 'x', rows });
        expect(workout.meta).toMatchObject({ name: 'My workout', author: 'You', category: 'Custom', duration: 1085 });
        const text = toZwo(workout);
        expect(text).toContain('<Warmup Duration="600" PowerLow="0.5" PowerHigh="0.75" Cadence="90"');
        expect(text).toContain('<SteadyState Duration="300" Power="1.05" Cadence="95"');
        expect(text).toContain('<SteadyState Duration="120" Slope="4"');
        expect(text).toContain('<Cooldown Duration="65" PowerLow="0.7" PowerHigh="0.4"');
        const read = models.workout.parse(text, 'x.zwo');
        expect(read.meta.name).toBe('My workout');
        expect(read.intervals.map((i) => i.duration)).toEqual([600, 300, 120, 65]);
        // every interval's steps fill it, to the second (a 65 s ramp used to end after 60 s)
        for(const interval of read.intervals) {
            expect(interval.steps.reduce((s, st) => s + st.duration, 0)).toBe(interval.duration);
        }
        expect(read.intervals[0].steps[0]).toMatchObject({ power: 0.5, cadence: 90 });
        expect(read.intervals[2].steps[0]).toMatchObject({ slope: 4 });
        expect(read.intervals[3].steps[0].power).toBe(0.7);
        expect(read.intervals[3].steps.at(-1).power).toBe(0.4);
    });
});

describe('Create: editing a saved workout', () => {
    test('what was saved comes back as the same intervals', () => {
        const rows = [
            { duration: 600, power: 0.5, ramp: 0.75, cadence: 90, slope: null },
            { duration: 300, power: 1.05, ramp: null, cadence: null, slope: null },
            { duration: 120, power: NaN, ramp: null, cadence: null, slope: 4 },
            { duration: 65, power: 0.7, ramp: 0.4, cadence: null, slope: null },
        ];
        const saved = models.workout.parse(toZwo(buildWorkout({ name: 'Mine', category: 'Tempo', description: 'd', rows })), 'Mine.zwo');
        expect(isEditable(saved)).toBe(true);
        const back = workoutToEditable(saved, 250);
        expect(back.meta).toEqual({ name: 'Mine', category: 'Tempo', description: 'd' });
        expect(back.messages).toBe(false);
        expect(back.rows).toEqual([
            { duration: 600, power: 0.5, ramp: 0.75, cadence: 90, slope: null },
            { duration: 300, power: 1.05, ramp: null, cadence: null, slope: null },
            { duration: 120, power: NaN, ramp: null, cadence: null, slope: 4 },
            { duration: 65, power: 0.7, ramp: 0.4, cadence: null, slope: null },
        ]);
    });
    test('uploads: watts in the file, free rides, text messages', () => {
        // Power="180" means watts
        expect(intervalToRow({ duration: 60, steps: [{ duration: 60, power: 180 }] }, 240).power).toBe(0.75);
        // a SteadyState with nothing is a flat free ride (slope 0), a slope wins over power
        expect(intervalToRow({ duration: 60, steps: [{ duration: 60, power: 0, slope: 0 }] }, 240)).toMatchObject({ slope: 0 });
        expect(intervalToRow({ duration: 60, steps: [{ duration: 60, power: 0.7, slope: 2.1 }] }, 240)).toMatchObject({ slope: 2.1 });
        // power with slope 0 (IntervalsT OffSlope="0") rides on power
        expect(intervalToRow({ duration: 60, steps: [{ duration: 60, power: 0.7, slope: 0 }] }, 240)).toMatchObject({ power: 0.7, slope: null });
        // no description saved, none read back
        const plain = models.workout.parse(toZwo(buildWorkout({ name: 'P', category: '', description: '', rows: [{ duration: 60, power: 0.5, ramp: null, cadence: null, slope: null }] })), 'P.zwo');
        expect(workoutToEditable(plain, 250).meta.description).toBe('');
        const withText = { meta: { name: 'x' }, intervals: [{ duration: 60, steps: [{ duration: 60, power: 0.5, messages: [{ message: 'hi' }] }] }] };
        expect(workoutToEditable(withText, 250).messages).toBe(true);
        // a course (distances) is not intervals
        expect(isEditable({ meta: {}, points: [], intervals: [{ duration: 0, steps: [{ distance: 100 }] }] })).toBe(false);
        expect(isEditable({ meta: {} })).toBe(false);
    });
});

