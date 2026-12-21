const dateFmt = new Intl.DateTimeFormat('en-PH', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'Asia/Manila' });
const dateTimeFmt = new Intl.DateTimeFormat('en-PH', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Manila' });

export function fmtDate(d: string | null | undefined) {
  if (!d) return '—';
  return dateFmt.format(new Date(d.length === 10 ? `${d}T00:00:00+08:00` : d));
}

export function fmtDateTime(d: string | null | undefined) {
  return d ? dateTimeFmt.format(new Date(d)) : '—';
}

export function fmtBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function tenure(dateHired: string) {
  const ms = Date.now() - new Date(`${dateHired}T00:00:00+08:00`).getTime();
  const months = Math.floor(ms / (30.44 * 86_400_000));
  if (months < 12) return `${months} mo`;
  const y = Math.floor(months / 12);
  const m = months % 12;
  return m ? `${y} yr ${m} mo` : `${y} yr`;
}

export function daysLabel(days: number | null | undefined) {
  if (days === null || days === undefined) return '';
  if (days < 0) return `${-days} day${days === -1 ? '' : 's'} overdue`;
  if (days === 0) return 'today';
  return `in ${days} day${days === 1 ? '' : 's'}`;
}
