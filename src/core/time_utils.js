'use strict';

const TZ = 'Europe/Istanbul';

let _override = null;

function parseFlexibleIso(s) {
  let str = String(s || '').trim();
  if (!str) return null;
  const hasZ = /Z$/.test(str);
  const hasOffset = /[+-]\d{2}:?\d{2}$/.test(str);
  if (!hasZ && !hasOffset) {
    str = str + '+03:00';
  }
  const d = new Date(str);
  if (isNaN(d.getTime())) return null;
  return d;
}

function setNowOverride(iso) {
  if (!iso) {
    _override = null;
    return;
  }
  const parsed = parseFlexibleIso(iso);
  if (!parsed) {
    throw new Error(`Invalid --now value: ${iso}`);
  }
  _override = parsed.getTime();
}

function clearNowOverride() {
  _override = null;
}

function getNowOverride() {
  return _override == null ? null : new Date(_override).toISOString();
}

function now() {
  return _override == null ? new Date() : new Date(_override);
}

function nowIso() {
  return now().toISOString();
}

function localDateString(date) {
  const d = date || now();
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  return fmt.format(d);
}

function localTimeString(date) {
  const d = date || now();
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
  return fmt.format(d);
}

function formatIstanbulTime(input) {
  if (!input) return null;
  const d = input instanceof Date ? input : parseFlexibleIso(input);
  if (!d) return null;
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
  return fmt.format(d);
}

function formatSleepWindow(startIso, endIso) {
  const start = formatIstanbulTime(startIso);
  const end = formatIstanbulTime(endIso);
  if (!start || !end) return null;
  return `${start} - ${end}`;
}

function formatDurationMinutesHuman(minutes, opts) {
  const o = opts || {};
  if (minutes == null) return null;
  const total = Math.max(0, Math.round(minutes));
  const h = Math.floor(total / 60);
  const m = total % 60;
  const locale = o.locale || 'en';
  const compact = o.compact !== false;
  if (locale === 'tr') {
    return compact ? `${h} sa ${m} dk` : `${h} saat ${m} dakika`;
  }
  return `${h} h ${m} min`;
}

function durationMinutes(startIso, endIso) {
  const a = new Date(startIso).getTime();
  const b = new Date(endIso).getTime();
  if (isNaN(a) || isNaN(b)) return null;
  return Math.max(0, Math.round((b - a) / 60000));
}

function addDaysLocal(dateStr, deltaDays) {
  const [y, m, d] = String(dateStr).split('-').map(n => parseInt(n, 10));
  const base = new Date(Date.UTC(y, m - 1, d));
  base.setUTCDate(base.getUTCDate() + deltaDays);
  const yy = base.getUTCFullYear();
  const mm = String(base.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(base.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function lastNDates(n, refDateStr) {
  const ref = refDateStr || localDateString();
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    out.push(addDaysLocal(ref, -i));
  }
  return out;
}

module.exports = {
  TZ,
  setNowOverride,
  clearNowOverride,
  getNowOverride,
  now,
  nowIso,
  localDateString,
  localTimeString,
  formatIstanbulTime,
  formatSleepWindow,
  formatDurationMinutesHuman,
  durationMinutes,
  addDaysLocal,
  lastNDates,
  parseFlexibleIso
};
