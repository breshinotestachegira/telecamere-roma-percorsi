'use strict';

// Assi stradali OSM compresi fra i limiti pubblicati da Roma Mobilità.
const appiaRoads = [
  [[41.873253, 12.501580], [41.872141, 12.502036], [41.871979, 12.502049], [41.870597, 12.501941],
    [41.870482, 12.501961], [41.868760, 12.502393], [41.867104, 12.502969], [41.866704, 12.503264],
    [41.866409, 12.503529], [41.866106, 12.504451], [41.865798, 12.505128], [41.865040, 12.506075],
    [41.862038, 12.509435], [41.860035, 12.511715], [41.858564, 12.513395]],
  [[41.858129, 12.508904], [41.858249, 12.508943], [41.858332, 12.508894], [41.859375, 12.507840],
    [41.859899, 12.507046], [41.860385, 12.506193], [41.860876, 12.505490], [41.861178, 12.505258],
    [41.862514, 12.504823], [41.863916, 12.504191], [41.864939, 12.504012], [41.865581, 12.503834],
    [41.866409, 12.503529]],
];

const romeClock = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function isHoliday(date) {
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const holidays = [101, 106, 425, 501, 602, 629, 815, 1101, 1208, 1225, 1226];
  if (holidays.includes(month * 100 + day)) return true;
  if (month !== 3 && month !== 4) return false;
  const year = date.getUTCFullYear();
  const century = Math.floor(year / 100);
  const cycle = year % 19;
  const leap = year % 100;
  const adjustment = (19 * cycle + century - Math.floor(century / 4) -
    Math.floor((century - Math.floor((century + 8) / 25) + 1) / 3) + 15) % 30;
  const offset = (32 + 2 * (century % 4) + 2 * Math.floor(leap / 4) - adjustment - leap % 4) % 7;
  const correction = Math.floor((cycle + 11 * adjustment + 22 * offset) / 451);
  const easter = adjustment + offset - 7 * correction + 114;
  const monday = Date.UTC(year, Math.floor(easter / 31) - 1, easter % 31 + 2);
  return date.getTime() === monday;
}

function activeZtl(instant) {
  const parts = Object.fromEntries(romeClock.formatToParts(instant).map(part => [part.type, Number(part.value)]));
  const today = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  const key = parts.year * 10000 + parts.month * 100 + parts.day;
  const weekday = today.getUTCDay();
  const minute = parts.hour * 60 + parts.minute;
  const holiday = isHoliday(today);
  const workday = weekday !== 0 && !holiday;
  const active = new Set();
  const add = (zone, on) => { if (on) active.add(zone); };
  const dayWindow = (start, end) => minute >= start && minute < end;

  if (key >= 20261207 && key <= 20261226) {
    const christmasHours = key !== 20261225 && dayWindow(390, 1200);
    add('centro-diurna', christmasHours);
    add('tridente', christmasHours);
  } else {
    add('centro-diurna', workday && dayWindow(weekday === 6 ? 840 : 390, 1080));
    add('tridente', workday && dayWindow(weekday === 6 ? 600 : 390, 1140));
  }
  add('trastevere-diurna', workday && dayWindow(390, 600));
  add('appia', key >= 20260919 && (weekday === 0 || weekday === 6) && parts.month !== 8 && dayWindow(420, 1140));
  add('fascia-verde', key >= 20261101 && key <= 20271031 && workday);
  add('tangenziale', key >= 20260813 && key <= 20270630 && (minute < 360 || minute >= 1380));

  // Alle 02:00 vale il calendario della sera precedente.
  const night = minute < 180 ? new Date(today.getTime() - 86400000) : today;
  const nightWeekday = night.getUTCDay();
  const nightMonth = night.getUTCMonth() + 1;
  if (nightMonth !== 8) {
    const fridaySaturday = nightWeekday === 5 || nightWeekday === 6;
    const centreNight = fridaySaturday && !isHoliday(night) && (minute < 180 || minute >= 1380);
    add('centro-notturna', centreNight);
    add('monti', centreNight);
    add('testaccio', centreNight);
    const extraSummerNight = nightMonth >= 5 && nightMonth <= 10 && (nightWeekday === 3 || nightWeekday === 4);
    const otherNight = (fridaySaturday || extraSummerNight) && (minute < 180 || minute >= 1290);
    add('trastevere-notturna', otherNight);
    add('san-lorenzo', otherNight);
  }
  return active;
}

function ztlDuring(start, durationSeconds) {
  const active = activeZtl(start);
  const end = start + Math.ceil(durationSeconds * 1000);
  for (let minute = Math.floor(start / 60000) * 60000 + 60000; minute <= end; minute += 60000) {
    for (const id of activeZtl(minute)) active.add(id);
  }
  return active;
}
