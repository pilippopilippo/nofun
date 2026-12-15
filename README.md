# nofun

> **nofun is a modified copy of [Auuki](https://github.com/dvmarinoff/Auuki)** by Dimitar Marinov, under the GNU AGPL-3.0 (`LICENSE.txt`), first changed on 2026-11-08. It is not affiliated with auuki.com.

An indoor cycling app in the browser for structured workouts on a smart trainer over Bluetooth, with the time-crunched training plans of [timecrunchy](https://github.com/pilippopilippo/timecrunchy).

**Live:** https://pilippopilippo.github.io/nofun/

## Ride

Before riding, Ride shows the workout, the devices (connect with one tap) and Start; "Ride screen" shows the riding layout without starting. While riding: power and target, the zone band, interval time left with the interval's average power, normalized power and average cadence, cadence, heart rate, elapsed and workout time left, and what comes next, always on one screen; the workout graph draws your power and cadence as you ride. In ERG, -/+ (or a typed target) during a workout is yours until the next interval (in FTP tests, until the next step); "↺ Workout" gives it back at once. Hold keeps the mode and the target for the rest of the ride, until released. Auto pause: stop pedalling and after the seconds set in You (Off, 3, 5, 10 s; 5 s by default) the ride pauses, and goes on at the first pedal stroke; it reads the cadence (the power when there is none) and never pauses a ride without data or an FTP test. At the end of the workout the ride ends by itself (the timer stops, no Stop needed). A ride is never lost to the browser: it is saved at its first second, then every 5 s, and when the page goes away; a reload, Back or a closed tab (the browser asks first) brings it back on Ride, paused where it was left, with all it recorded: Resume, End and save, or Discard. After Stop or the end: time, averages, energy, distance, the work intervals against their target, the FIT file and the Garmin Connect import.

## Library and You

The menu is Plan · Ride · Library · You. Library has three tabs: Workouts (the list), Create (intervals with duration, power in watts or % of FTP, an optional range of power, ramp, cadence or slope; a range is saved as PowerRangeLow/PowerRangeHigh like the plans, and in ERG the target moves inside it with your cadence, starting at the power or, with none, in the middle; the profile and total time follow every change; Save puts the workout in Workouts, under Yours, as % of FTP so its watts follow your FTP; Download gives the .zwo) and Rides (your rides, then the report of this ride). While riding, Previous and Skip move one interval at a time.

Library: search by name or type, filters (FTP tests, Auuki classics, yours), Upload .zwo, Create workout (the editor), Edit on your own workouts (Save changes puts the new version in its place, Save as new keeps both), and the workout you picked with Ride it. You: Profile first (name, weight, FTP, both FTP tests and their history, your data and backups), then Devices and options. The ramp test ends by itself when your cadence stays under 50 rpm (when your devices give no cadence, when your power drops under half the step); a test's result goes to the FTP history as soon as it ends, and Use makes it your FTP. A ride brought back after a reload brings its FTP test back too. FTP goes from 50 to 600 W. Stop asks for confirmation inside the app.

## Use it

Chrome, Edge or Brave (Web Bluetooth). On Linux you may need `chrome://flags/#enable-experimental-web-platform-features`.

## Credits

nofun is built on [Auuki](https://github.com/dvmarinoff/Auuki) by Dimitar Marinov and contributors (AGPL-3.0). The plans and zones come from *The Time-Crunched Cyclist* by Chris Carmichael (3rd edition), adapted in timecrunchy (MIT).

---

