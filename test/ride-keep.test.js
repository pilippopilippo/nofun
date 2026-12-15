/**
 * @jest-environment jsdom
 */
import { summary, saveDue } from '../src/ride-keep.js';

describe('ride keep: when a ride is saved', () => {
    test('at its first second, then every 5 s', () => {
        const due = [...Array(16).keys()].filter(saveDue);
        expect(due).toEqual([1, 5, 10, 15]);
    });
});

describe('ride keep: where an unfinished ride was left', () => {
    const workout = { meta: { name: 'Keep me' }, intervals: [{ duration: 10 }, { duration: 20 }, { duration: 600 }] };
    test('the interval and the time left of the workout', () => {
        expect(summary({ workout, elapsed: 35, intervalIndex: 2, lapTime: 595, workoutStatus: 'started' }))
            .toEqual({ name: 'Keep me', elapsed: 35, interval: 3, intervals: 3, left: 595 });
        expect(summary({ workout, elapsed: 13, intervalIndex: 1, lapTime: 17, workoutStatus: 'started' }).left).toBe(617);
    });
    test('a free ride has no time left', () => {
        expect(summary({ workout: { meta: {}, intervals: [] }, elapsed: 90, intervalIndex: 0, lapTime: 90, workoutStatus: 'stopped' }))
            .toEqual({ name: 'Ride', elapsed: 90, interval: 0, intervals: 0, left: null });
    });
});
